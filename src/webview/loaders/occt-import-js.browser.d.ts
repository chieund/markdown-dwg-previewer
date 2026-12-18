/**
 * Types for the vendored occt-import-js glue (`occt-import-js.browser.js`).
 *
 * The upstream package ships no declarations. These are transcribed from its
 * README and `src/js-interface.cpp` of the 0.0.23 source, which is what the
 * WASM build actually emits — the result is plain JSON, and mesh geometry is
 * documented as three.js-compatible.
 */

/** Triangulation quality settings; `null` means the engine defaults. */
export interface OcctReadStepParams {
  /** Linear unit of the output coordinates. Default is millimeter. */
  linearUnit?: 'millimeter' | 'centimeter' | 'meter' | 'inch' | 'foot';
  linearDeflectionType?: 'bounding_box_ratio' | 'absolute_value';
  linearDeflection?: number;
  angularDeflection?: number;
}

/** A face of the source B-rep, as a range of triangle indices. */
export interface OcctBrepFace {
  first: number;
  last: number;
  /** r, g, b in 0–1, or null when the face has no color of its own. */
  color: [number, number, number] | null;
}

export interface OcctMesh {
  name: string;
  /** r, g, b in 0–1; absent when the solid carries no assigned color. */
  color?: [number, number, number];
  brep_faces?: OcctBrepFace[];
  attributes: {
    position: { array: number[] };
    normal?: { array: number[] };
  };
  index: { array: number[] };
}

export interface OcctReadStepResult {
  success: boolean;
  root?: { name: string; meshes: number[]; children: unknown[] };
  meshes: OcctMesh[];
}

export interface OcctModule {
  ReadStepFile(fileContent: Uint8Array, params: OcctReadStepParams | null): OcctReadStepResult;
}

declare function occtimportjs(settings?: {
  /** Maps the wasm file name the glue asks for; return the full URI to fetch. */
  locateFile?: (path: string, scriptDirectory: string) => string;
}): Promise<OcctModule>;

export default occtimportjs;
