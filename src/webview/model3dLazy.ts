import type * as Model3dView from './model3dView';
import type { Model3dDataMessage, Model3dOpenMessage } from '../shared/types3d';

export type Model3dViewModule = Pick<
  typeof Model3dView,
  'activeModel3dFormat' | 'closeModel3d' | 'showModel3dData' | 'showModel3dOpen'
>;

/**
 * The 3D view, loaded the first time a model is shown. three.js and the engine
 * glue are over ten times the size of the rest of the webview, and most
 * drawings never need them.
 */
export class LazyModel3d {
  private view: Model3dViewModule | null = null;
  private loading: Promise<Model3dViewModule> | null = null;
  /** What to show once the code is here; replaced or dropped if the user moves on. */
  private pending: { format: string; show: (view: Model3dViewModule) => void } | null = null;

  constructor(
    private readonly load: () => Promise<Model3dViewModule>,
    private readonly onError: (message: string) => void
  ) {}

  /** The format on screen or on its way there; null while the 3D view is closed. */
  activeFormat(): string | null {
    return this.pending?.format ?? this.view?.activeModel3dFormat() ?? null;
  }

  close(): void {
    this.pending = null;
    this.view?.closeModel3d();
  }

  showOpen(root: HTMLElement, message: Model3dOpenMessage, back?: () => void): void {
    this.show(message.format, (view) => view.showModel3dOpen(root, message, back));
  }

  showData(root: HTMLElement, message: Model3dDataMessage, back?: () => void): void {
    this.show('dxf3d', (view) => view.showModel3dData(root, message, back));
  }

  private show(format: string, show: (view: Model3dViewModule) => void): void {
    if (this.view) {
      show(this.view);
      return;
    }
    this.pending = { format, show };
    if (this.loading) return;
    this.loading = this.load();
    this.loading.then(
      (view) => {
        this.view = view;
        const next = this.pending;
        this.pending = null;
        next?.show(view);
      },
      (err: unknown) => {
        this.loading = null;
        const wanted = this.pending !== null;
        this.pending = null;
        if (wanted) this.onError(err instanceof Error ? err.message : String(err));
      }
    );
  }
}

/** The global out/webview/model3d.js defines (`globalName` in esbuild.js). */
declare global {
  interface Window {
    DwgModel3d?: Model3dViewModule;
  }
}

/** Loads model3d.js from beside the script at `mainUrl`. A page may also include it up front. */
export function loadModel3dScript(mainUrl: string): Promise<Model3dViewModule> {
  if (window.DwgModel3d) return Promise.resolve(window.DwgModel3d);
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('The 3D view could not be loaded. Reload the window and try again.'));
    const script = document.createElement('script');
    script.src = new URL('model3d.js', mainUrl).toString();
    script.onload = () => (window.DwgModel3d ? resolve(window.DwgModel3d) : fail());
    script.onerror = fail;
    document.head.appendChild(script);
  });
}
