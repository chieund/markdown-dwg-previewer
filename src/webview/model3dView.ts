import { Viewer3d, type ViewPreset } from './viewer3d';
import { buildInline3d } from './loaders/inline3d';
import { loadModel3d } from './loaders/index';
import type { Model3dDataMessage, Model3dOpenMessage } from '../shared/types3d';

/**
 * The 3D side of the editor: toolbar, canvas and status bar, mirroring the 2D
 * layout. One model on screen at a time — a reload or a new message replaces
 * the whole view, the same way renderScene does for sheets.
 */

interface ActiveModel3d {
  viewer: Viewer3d;
  status: HTMLElement;
  name: string;
  format: string;
  notes: string[];
  /** Bumped per load; a stale load must not paint over a newer one. */
  generation: number;
  gridVisible: boolean;
}

let active: ActiveModel3d | null = null;
let nextGeneration = 1;

const FORMAT_LABELS: Record<string, string> = {
  glb: 'GLB',
  gltf: 'glTF',
  ifc: 'IFC',
  step: 'STEP',
  dxf3d: 'DXF 3D',
};

/** Host → webview: open a 3D file (GLB/GLTF/IFC/STEP), fetched from `fileUri`. */
export function showModel3dOpen(root: HTMLElement, message: Model3dOpenMessage, back?: () => void): void {
  closeModel3d();
  try {
    const generation = build3dShell(root, message.name, message.format, back);
    const viewer = active?.viewer;
    if (!viewer) return;
    show3dLoading(root);
    void (async () => {
      try {
        const loaded = await loadModel3d(message.format, message.fileUri, message.engineUri);
        if (active?.generation !== generation) return;
        clear3dLoading(root);
        viewer.setModel(loaded.root);
        if (active) {
          active.notes = loaded.notes ?? [];
          refresh3dStatus();
        }
      } catch (err) {
        if (active?.generation !== generation) return;
        show3dError(root, describeError(err));
      }
    })();
  } catch (err) {
    // A viewer that cannot start — no WebGL, say — must name the reason
    // instead of leaving a spinner the model never lands in.
    active = null;
    show3dError(root, describeError(err));
  }
}

/**
 * Host → webview: show inline 3D geometry the host parsed out of a DXF file.
 *
 * `back` puts a "2D" button on the toolbar for the toggle case — a file can
 * hold both a 2D sheet and 3D content, and the user moves between them.
 */
export function showModel3dData(root: HTMLElement, message: Model3dDataMessage, back?: () => void): void {
  closeModel3d();
  let generation: number;
  try {
    generation = build3dShell(root, message.name, 'dxf3d', back);
  } catch (err) {
    // No WebGL: say so, instead of an empty canvas
    show3dError(root, describeError(err));
    return;
  }
  const viewer = active?.viewer;
  if (!viewer) return;
  if (!message.meshes.length) {
    show3dError(
      root,
      message.skippedEntityTypes?.length
        ? `This file's 3D content uses types this viewer cannot draw yet: ${message.skippedEntityTypes.join(', ')}.`
        : 'This file holds no 3D geometry.'
    );
    return;
  }
  viewer.setModel(buildInline3d(message.meshes));
  if (active?.generation === generation) {
    active.notes = [];
    if (message.skippedEntityTypes?.length) active.notes.push(`Not drawn: ${message.skippedEntityTypes.join(', ')}`);
    if (message.truncated) active.notes.push('Model cut short — it holds more geometry than the viewer collects');
    refresh3dStatus();
  }
}

/** The format on screen in the 3D view, or null while it is closed. */
export function activeModel3dFormat(): string | null {
  return active?.format ?? null;
}

export function closeModel3d(): void {
  active?.viewer.dispose();
  active = null;
}

/** Builds toolbar, canvas and status bar; returns the generation token of the new view. */
function build3dShell(root: HTMLElement, name: string, format: string, back?: () => void): number {
  root.innerHTML = '';
  const toolbar = document.createElement('div');
  toolbar.className = 'dwg-toolbar';

  if (back) {
    const back2d = document.createElement('button');
    back2d.className = 'dwg-layer-button';
    back2d.textContent = '← 2D';
    back2d.title = 'Back to the 2D drawing';
    back2d.addEventListener('click', back);
    toolbar.appendChild(back2d);
  }

  const title = document.createElement('span');
  title.className = 'dwg-banner-text';
  title.textContent = name;
  title.title = name;
  const badge = document.createElement('span');
  badge.className = 'dwg-banner';
  badge.textContent = FORMAT_LABELS[format] ?? format.toUpperCase();
  toolbar.append(title, badge);

  const addButtons = (defs: [label: string, title: string, run: () => void][]) => {
    for (const [label, title_, run] of defs) {
      const button = document.createElement('button');
      button.className = 'dwg-zoom-button';
      button.textContent = label;
      button.title = title_;
      button.addEventListener('click', run);
      toolbar.appendChild(button);
    }
  };
  addButtons([
    ['Fit', 'Fit the model to the view', () => active?.viewer.fit()],
    ['Iso', 'View from the top-front-right corner', () => setView('iso')],
    ['Top', 'View from directly above', () => setView('top')],
    ['Front', 'View from the front', () => setView('front')],
    ['Right', 'View from the right', () => setView('right')],
    ['Wire', 'Toggle wireframe', () => {
      active?.viewer.toggleWireframe();
      refresh3dStatus();
    }],
    ['Grid', 'Show or hide the ground grid', () => {
      if (!active) return;
      active.gridVisible = !active.gridVisible;
      active.viewer.setGround(active.gridVisible);
    }],
  ]);

  const canvasHost = document.createElement('div');
  canvasHost.className = 'dwg-canvas';
  const workspace = document.createElement('div');
  workspace.className = 'dwg-workspace';
  workspace.append(canvasHost);

  root.append(toolbar, workspace);

  const status = document.createElement('div');
  status.className = 'dwg-statusbar';
  root.appendChild(status);

  const generation = nextGeneration++;
  let viewer: Viewer3d;
  try {
    viewer = new Viewer3d(canvasHost);
  } catch (err) {
    // RDP sessions and GPU-less machines offer no WebGL context; without this
    // the failure is a blank canvas with a spinner that never leaves.
    throw new Error(
      'The 3D view could not start — this VS Code window has no WebGL. ' +
        'VS Code usually fixes this after restarting with graphics acceleration on ' +
        `(original error: ${err instanceof Error ? err.message : String(err)})`
    );
  }
  active = { viewer, status, name, format, notes: [], generation, gridVisible: true };
  refresh3dStatus();
  return generation;
}

function setView(preset: ViewPreset): void {
  active?.viewer.setView(preset);
}

function refresh3dStatus(): void {
  if (!active) return;
  const stats = active.viewer.stats();
  const parts = [
    `${FORMAT_LABELS[active.format] ?? active.format.toUpperCase()}`,
    `${stats.objects} objects`,
    `${formatInt(stats.triangles)} triangles`,
    ...active.notes,
  ];
  active.status.textContent = '';
  const left = document.createElement('span');
  left.textContent = parts.join(' · ');
  active.status.appendChild(left);
  active.status.appendChild(Object.assign(document.createElement('span'), { className: 'dwg-status-hint', textContent: 'Drag = orbit · Scroll = zoom · Right-drag = pan' }));
  active.status.appendChild(document.createElement('span'));
}

function formatInt(n: number): string {
  return n.toLocaleString('en-US');
}

/** The canvas spins while the file (and for IFC/STEP, the engine) loads. */
function show3dLoading(root: HTMLElement): void {
  const canvas = root.querySelector('.dwg-canvas');
  if (!canvas) return;
  const spinner = document.createElement('div');
  spinner.className = 'dwg-loading3d';
  spinner.innerHTML = `
    <div class="dwg-spinner"></div>
    <span>Loading model…</span>
  `;
  canvas.appendChild(spinner);
}

function clear3dLoading(root: HTMLElement): void {
  root.querySelector('.dwg-loading3d')?.remove();
}

function show3dError(root: HTMLElement, message: string): void {
  const canvas = root.querySelector('.dwg-canvas');
  const host = canvas ?? root;
  host.textContent = '';
  const pre = document.createElement('pre');
  pre.className = 'dwg-error';
  pre.textContent = `Could not show this 3D model.\n\n${message}`;
  host.appendChild(pre);
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
