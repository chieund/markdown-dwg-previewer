/**
 * Shared types for 3D models, mirroring types.ts.
 *
 * The webview postMessage channel serialises as JSON, so geometry crosses the
 * boundary as plain arrays — typed arrays and ArrayBuffers do not survive it.
 * GLB/GLTF/IFC/STEP bytes never cross it: the webview fetches the file itself
 * from a webview resource URI the host hands over.
 */

/** 3D formats the preview can open. `dxf3d` is DXF 3D content the host parsed. */
export type Model3dFormat = 'glb' | 'gltf' | 'ifc' | 'step' | 'dxf3d';

/** Maps a file extension (with or without the dot) to the 3D format it opens as. */
export function model3dFormatOfExtension(ext: string): Model3dFormat | undefined {
  switch (ext.toLowerCase().replace(/^\./, '')) {
    case 'glb':
      return 'glb';
    case 'gltf':
      return 'gltf';
    case 'ifc':
      return 'ifc';
    case 'step':
    case 'stp':
      return 'step';
    default:
      return undefined;
  }
}

/**
 * One chunk of inline 3D geometry, as the DXF parser collects it.
 *
 * `positions` holds flat xyz triples. Triangles read `indices` when present,
 * else every consecutive three vertices. `faceColors` is one rgb triplet per
 * triangle (0..1), so a hatch-coloured 3DFACE keeps its colour without
 * inflating the vertex buffer. `lines` marks wireframe content — 3D polylines
 * and mesh edges — drawn as segment pairs with `color` per chunk or
 * `faceColors` per pair.
 */
export interface Model3dMesh {
  name?: string;
  positions: number[];
  indices?: number[];
  faceColors?: number[];
  color?: [number, number, number];
  lines?: boolean;
}

/** The 3D content of one DXF file, sent alongside the 2D pages. */
export interface Model3dPayload {
  meshes: Model3dMesh[];
  /** Entity types the 2D pipeline skipped, e.g. SOLID3D (ACIS bodies). */
  skippedEntityTypes?: string[];
  /** Collection stopped at the triangle/segment caps, so the model is partial. */
  truncated?: boolean;
}

/** Host → webview: open a 3D file; the webview fetches its bytes from `fileUri`. */
export interface Model3dOpenMessage {
  type: 'MODEL3D_OPEN';
  format: Exclude<Model3dFormat, 'dxf3d'>;
  fileUri: string;
  name: string;
  /**
   * Webview URI of the format's WASM engine, when it has one (IFC, STEP) —
   * downloaded once into extension storage; absent for formats that need none.
   */
  engineUri?: string;
}

/** Host → webview: show inline 3D geometry the host already parsed. */
export interface Model3dDataMessage {
  type: 'MODEL3D_DATA';
  name: string;
  meshes: Model3dMesh[];
  skippedEntityTypes?: string[];
  /** Collection stopped at the caps, so what is shown is partial. */
  truncated?: boolean;
}

/** Host → webview: a 3D file this viewer cannot open (e.g. a git revision, not on disk). */
export interface Model3dErrorMessage {
  type: 'MODEL3D_ERROR';
  message: string;
}

/**
 * A 3D model sitting beside a drawing, offered when the drawing itself holds
 * no geometry — apps that pair a stub DXF with a real `.model.glb` next to it.
 */
export interface SiblingModel3d {
  format: Exclude<Model3dFormat, 'dxf3d'>;
  /** File name, shown on the button. */
  name: string;
  /** Absolute path on disk; the host resolves it to a webview URI on request. */
  path: string;
}

/** Webview → host: open the 3D model that sits beside an empty drawing. */
export interface Open3dSiblingMessage {
  type: 'OPEN_3D_SIBLING';
  path: string;
}
