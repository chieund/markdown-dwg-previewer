import * as vscode from 'vscode';
import * as path from 'path';
import { webviewHtml } from './webviewHtml';
import { debounce } from './dwg/cache';
import * as fs from 'fs';
import type { DrawingStore } from './ai/drawingStore';
import type { PreviewBridge } from './ai/previewBridge';
import type { DrawingKey } from './shared/types';
import { previewSource } from './previewSource';
import { model3dFormatOfExtension, type Model3dFormat, type SiblingModel3d } from './shared/types3d';
import { ensureWasmAsset } from './threeD/assetManager';
import { OCCT_WASM, WEB_IFC_WASM, type WasmAsset } from './threeD/assets';

/** CAD software writes a file in several steps; wait for it to settle before re-reading. */
const RELOAD_DEBOUNCE_MS = 300;

export class DwgEditorProvider implements vscode.CustomReadonlyEditorProvider {
  public static readonly viewType = 'dwgPreviewer.dwgView';

  constructor(
    private readonly context: vscode.ExtensionContext,
    /** Drawings on disk (`file:`), shared with the AI side. */
    private readonly store: DrawingStore,
    /** Any other scheme: read through `vscode.workspace.fs`, memory only, never disk-cached. */
    private readonly memoryStore: DrawingStore,
    private readonly bridge?: PreviewBridge
  ) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => {} };
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    const model3dFormat = model3dFormatOfExtension(path.extname(document.uri.fsPath));
    if (model3dFormat && model3dFormat !== 'dxf3d') {
      this.resolve3dEditor(document, webviewPanel, model3dFormat);
      return;
    }

    webviewPanel.webview.options = {
      enableScripts: true,
      // Named explicitly so a 3D model beside an empty drawing — and the
      // engines in storage — stay fetchable when the drawing is not in a
      // workspace folder (defaults only cover workspace + extension dir).
      localResourceRoots: [
        this.context.extensionUri,
        ...(document.uri.scheme === 'file' ? [vscode.Uri.file(path.dirname(document.uri.fsPath))] : []),
        this.context.globalStorageUri,
      ],
    };
    webviewPanel.webview.html = webviewHtml(webviewPanel.webview, this.context.extensionUri);

    const source = previewSource(document.uri, realPath);
    /** `file:` — one canonical path for the store, the bridge and the agent's keys, so a symlink matches. */
    const key = source.kind === 'file' ? source.path : source.key;
    const store = source.kind === 'file' ? this.store : this.memoryStore;
    /** Only a drawing on disk is offered to an agent; a `git:` revision or a virtual file is not. */
    const bridge = source.kind === 'file' ? this.bridge : undefined;
    /** Bumped per load; a slower, older load must not overwrite a newer one. */
    let generation = 0;
    let disposed = false;
    /** The version of the drawing this panel was last sent; what the agent's ids refer to. */
    let lastKey: DrawingKey | undefined;
    const registration = bridge?.register(
      key,
      {
        postMessage: (m) => webviewPanel.webview.postMessage(m),
        reveal: () => webviewPanel.reveal(undefined, true),
        get active() {
          return webviewPanel.active;
        },
        get visible() {
          return webviewPanel.visible;
        },
      },
      () => lastKey);

    const post = (run: number, message: unknown) => {
      if (!disposed && run === generation) void webviewPanel.webview.postMessage(message);
    };

    const sendContent = async () => {
      const run = ++generation;
      try {
        const { key: drawingKey, parsed } = await store.get(key, {
          progress: (stage) => post(run, { type: 'DXF_PROGRESS', stage }),
        });
        // A drawing that draws nothing but has a 3D model beside it — the way
        // Planmind pairs a stub DXF with its `.model.glb` — offers that model.
        const siblingModel3d = findSiblingModel3d(document.uri, parsed);
        post(run, { type: 'DXF_DATA', key: drawingKey, siblingModel3d, ...parsed });
        if (!disposed && run === generation) {
          lastKey = drawingKey;
          registration?.loaded();
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!disposed && run === generation) registration?.failed(message);
        post(run, { type: 'DXF_ERROR', message });
      }
    };

    const reload = debounce(() => void sendContent(), RELOAD_DEBOUNCE_MS);

    const subscriptions: vscode.Disposable[] = [];
    subscriptions.push(
      webviewPanel.webview.onDidReceiveMessage((message) => {
        if (message?.type === 'READY') {
          void sendContent();
        } else if (message?.type === 'AGENT_RESULT') {
          bridge?.receive(message);
        } else if (message?.type === 'EXPORT') {
          if ((message.format === 'svg' || message.format === 'png' || message.format === 'csv') && typeof message.data === 'string') {
            void this.saveExport(document.uri, message.format, message.data);
          }
        } else if (message?.type === 'CONNECT_AI') {
          void vscode.commands.executeCommand('dwgPreviewer.connectAgents');
        } else if (message?.type === 'OPEN_3D_SIBLING' && typeof message.path === 'string') {
          void this.openSibling3d(webviewPanel.webview, message.path);
        } else if (message?.type === 'COPY') {
          // A webview can be denied clipboard access; the host is not.
          if (typeof message.text === 'string') void vscode.env.clipboard.writeText(message.text);
        } else if (message?.type === 'EXPORT_FAILED') {
          void vscode.window.showErrorMessage(`Export failed: ${String(message.message)}`);
        }
      })
    );

    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        vscode.Uri.file(path.dirname(document.uri.fsPath)),
        path.basename(document.uri.fsPath)
      )
    );
    subscriptions.push(
      watcher,
      watcher.onDidChange(() => reload()),
      watcher.onDidCreate(() => reload()),
      watcher.onDidDelete(() => store.forget(key))
    );

    webviewPanel.onDidDispose(() => {
      disposed = true;
      registration?.dispose();
      reload.cancel();
      for (const subscription of subscriptions) subscription.dispose();
    });
  }

  /**
   * Opens a 3D model (GLB/GLTF/IFC/STEP). Parsing happens in the webview — the
   * host only hands over a webview URI for the file, so multi-hundred-MB models
   * never cross the message channel. The file's folder is a webview resource
   * root, since a .gltf may load sibling buffers and textures.
   */
  private resolve3dEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel,
    format: Exclude<Model3dFormat, 'dxf3d'>
  ): void {
    if (document.uri.scheme !== 'file') {
      webviewPanel.webview.options = { enableScripts: true };
      webviewPanel.webview.html = webviewHtml(webviewPanel.webview, this.context.extensionUri);
      const registration = webviewPanel.webview.onDidReceiveMessage((message) => {
        if (message?.type === 'READY') {
          void webviewPanel.webview.postMessage({
            type: 'MODEL3D_ERROR',
            message: '3D preview works on files on disk. This one comes from ' +
              `${document.uri.scheme} (a revision or a virtual file), which has no bytes to read.`,
          });
        }
      });
      webviewPanel.onDidDispose(() => registration.dispose());
      return;
    }

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        // Setting the list replaces the defaults, so the extension's own bundle
        // (out/webview/main.js) must be named here or the page loads no script.
        this.context.extensionUri,
        vscode.Uri.file(path.dirname(document.uri.fsPath)),
        // Where the IFC/STEP WASM engines are stored after their one-time download
        this.context.globalStorageUri,
      ],
    };
    webviewPanel.webview.html = webviewHtml(webviewPanel.webview, this.context.extensionUri);

    let disposed = false;
    /** Which formats need a WASM engine, and which one — resolved before the webview loads. */
    const engines: Partial<Record<Exclude<Model3dFormat, 'dxf3d'>, WasmAsset>> = {
      ifc: WEB_IFC_WASM,
      step: OCCT_WASM,
    };

    const send = async () => {
      if (disposed) return;
      let engineUri: string | undefined;
      const engine = engines[format];
      if (engine) {
        try {
          // First open confirms and downloads; later opens find the file already stored.
          engineUri = webviewPanel.webview.asWebviewUri(await ensureWasmAsset(this.context, engine)).toString();
        } catch (err) {
          if (!disposed) {
            void webviewPanel.webview.postMessage({
              type: 'MODEL3D_ERROR',
              message: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }
      }
      if (disposed) return;
      void webviewPanel.webview.postMessage({
        type: 'MODEL3D_OPEN',
        format,
        fileUri: webviewPanel.webview.asWebviewUri(document.uri).toString(),
        name: path.basename(document.uri.fsPath),
        engineUri,
      });
    };

    const subscription = webviewPanel.webview.onDidReceiveMessage((message) => {
      if (message?.type === 'READY') void send();
    });

    // CAD software writes a file in several steps; wait for it to settle before re-reading.
    const reload = debounce(() => void send(), RELOAD_DEBOUNCE_MS);
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        vscode.Uri.file(path.dirname(document.uri.fsPath)),
        path.basename(document.uri.fsPath)
      )
    );
    watcher.onDidChange(() => reload());
    watcher.onDidCreate(() => reload());

    webviewPanel.onDidDispose(() => {
      disposed = true;
      subscription.dispose();
      reload.cancel();
      watcher.dispose();
    });
  }

  /**
   * Opens the 3D model beside an empty drawing, in this same editor. The
   * engine download (IFC, STEP) is confirmed here, on the click, not before.
   */
  private async openSibling3d(webview: vscode.Webview, filePath: string): Promise<void> {
    const format = model3dFormatOfExtension(path.extname(filePath));
    if (!format || format === 'dxf3d') return;
    try {
      let engineUri: string | undefined;
      const engine = format === 'ifc' ? WEB_IFC_WASM : format === 'step' ? OCCT_WASM : undefined;
      if (engine) {
        engineUri = webview.asWebviewUri(await ensureWasmAsset(this.context, engine)).toString();
      }
      void webview.postMessage({
        type: 'MODEL3D_OPEN',
        format,
        fileUri: webview.asWebviewUri(vscode.Uri.file(filePath)).toString(),
        name: path.basename(filePath),
        engineUri,
      });
    } catch (err) {
      void webview.postMessage({
        type: 'MODEL3D_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async saveExport(source: vscode.Uri, format: 'svg' | 'png' | 'csv', data: string): Promise<void> {
    const suggestedName = `${path.basename(source.fsPath, path.extname(source.fsPath))}.${format}`;
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(source.with({ path: path.dirname(source.path) }), suggestedName),
      filters: { [format.toUpperCase()]: [format] },
    });
    if (!target) return;

    try {
      // PNG arrives base64-encoded from the canvas; text formats are plain.
      const bytes = format === 'png' ? Buffer.from(data, 'base64') : Buffer.from(data, 'utf-8');
      await vscode.workspace.fs.writeFile(target, bytes);
      void vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath)}`);
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Failed to write file: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}

/** The tools match on real paths, so a symlinked workspace still finds its panel. */
function realPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

/** Model formats offered for a stub drawing, in the order a user would prefer them. */
const SIBLING_MODEL_EXTENSIONS = ['glb', 'ifc', 'step', 'stp', 'gltf'];

/**
 * The 3D model beside a drawing that holds no geometry at all — Planmind's
 * stub DXFs pair with a `.model.glb` next to them. A drawing with any drawn
 * entity on any page (or a virtual file) offers nothing.
 */
function findSiblingModel3d(uri: vscode.Uri, parsed: { pages: { entities: unknown[] }[] }): SiblingModel3d | undefined {
  if (uri.scheme !== 'file') return undefined;
  if (parsed.pages.some((page) => page.entities.length > 0)) return undefined;
  const base = path.basename(uri.fsPath, path.extname(uri.fsPath));
  for (const ext of SIBLING_MODEL_EXTENSIONS) {
    const candidate = path.join(path.dirname(uri.fsPath), `${base}.model.${ext}`);
    const format = model3dFormatOfExtension(ext);
    if (format && format !== 'dxf3d' && fs.existsSync(candidate)) {
      return { format, name: path.basename(candidate), path: candidate };
    }
  }
  return undefined;
}
