import * as vscode from 'vscode';

/**
 * The 3D geometry engines (web-ifc, OpenCascade) are WASM modules too big to
 * ship in the extension. They are downloaded once into extension storage, on
 * the first IFC or STEP file the user opens, after a confirmation.
 *
 * The URLs pin the exact npm version of the bundled JS glue (`^0.0.x` resolves
 * to exactly that version), because a WASM build older or newer than its glue
 * fails to load. Bump the dependency and the URL together.
 */

const ASSETS_DIR = '3d-assets';

export interface WasmAsset {
  /** What the engine is called in messages. */
  label: string;
  /** File name inside the assets dir. */
  file: string;
  /** CDN URL pinned to the bundled glue version. */
  url: string;
  /** Approximate size, shown in the confirmation. */
  sizeMb: number;
}

export const WEB_IFC_WASM: WasmAsset = {
  label: 'IFC geometry engine (web-ifc)',
  file: 'web-ifc.wasm',
  url: 'https://cdn.jsdelivr.net/npm/web-ifc@0.0.81/web-ifc.wasm',
  sizeMb: 1.7,
};

export const OCCT_WASM: WasmAsset = {
  label: 'STEP geometry engine (OpenCascade)',
  file: 'occt-import-js.wasm',
  url: 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/occt-import-js.wasm',
  sizeMb: 7.3,
};

/**
 * Returns the stored asset, downloading it first if needed.
 *
 * @returns the file URI to hand to the webview (via `asWebviewUri`).
 * @throws when the user declines or the download fails; the caller shows it.
 */
export async function ensureWasmAsset(context: vscode.ExtensionContext, asset: WasmAsset): Promise<vscode.Uri> {
  const dir = vscode.Uri.joinPath(context.globalStorageUri, ASSETS_DIR);
  const target = vscode.Uri.joinPath(dir, asset.file);
  try {
    await vscode.workspace.fs.stat(target);
    return target;
  } catch {
    // Not stored yet — download below.
  }

  const answer = await vscode.window.showInformationMessage(
    `Opening this file needs the ${asset.label} (~${asset.sizeMb} MB), downloaded once to this extension's storage. Download it now?`,
    'Download'
  );
  if (answer !== 'Download') {
    throw new Error(`The ${asset.label} is needed to open this file, and it was not downloaded.`);
  }

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Downloading ${asset.label}…` },
    async () => {
      await vscode.workspace.fs.createDirectory(dir);
      const response = await fetch(asset.url);
      if (!response.ok) throw new Error(`Download failed (${response.status} ${response.statusText})`);
      const bytes = Buffer.from(await response.arrayBuffer());
      // Written under a temp name and renamed, so a failed download never leaves a half file behind
      const temp = vscode.Uri.joinPath(dir, `${asset.file}.part`);
      await vscode.workspace.fs.writeFile(temp, bytes);
      await vscode.workspace.fs.rename(temp, target, { overwrite: true });
    }
  );
  return target;
}
