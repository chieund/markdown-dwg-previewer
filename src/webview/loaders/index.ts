import * as THREE from 'three';
import type { Model3dFormat } from '../../shared/types3d';
import { loadGltf } from './gltf';
import { loadIfc } from './ifc';
import { loadStep } from './step';

export interface Loaded3dModel {
  root: THREE.Object3D;
  /** Extra lines for the status bar, e.g. how the file was read. */
  notes?: string[];
}

/**
 * Loads a 3D file the webview fetched itself, from the webview URI the host gave.
 *
 * Each format gets its own module; a failure here surfaces in the 3D view's
 * error state with whatever the loader could say. `engineUri` is the webview
 * URI of the format's WASM engine, when its host has put one in storage.
 */
export async function loadModel3d(format: Model3dFormat, fileUri: string, engineUri?: string): Promise<Loaded3dModel> {
  switch (format) {
    case 'glb':
    case 'gltf':
      return loadGltf(format, fileUri);
    case 'ifc':
      return loadIfc(fileUri, requireEngine(engineUri, 'IFC'));
    case 'step':
      return loadStep(fileUri, requireEngine(engineUri, 'STEP'));
    default:
      throw new Error(`No 3D loader for "${format}"`);
  }
}

function requireEngine(engineUri: string | undefined, format: string): string {
  if (!engineUri) {
    throw new Error(`The ${format} geometry engine is not in storage yet — try reopening the file.`);
  }
  return engineUri;
}
