import { createHash } from 'node:crypto';

/**
 * A WASM engine, pinned to the exact npm version of the bundled JS glue: a build
 * older or newer than its glue fails to load. Bump the dependency, `version` and
 * `sha256` together — test/viewer3d.test.ts checks them against node_modules.
 */
export interface WasmAsset {
  /** What the engine is called in messages. */
  label: string;
  /** npm package it is published in. */
  package: string;
  version: string;
  /** File name in extension storage. */
  file: string;
  /** Path inside the npm package. */
  packagePath: string;
  sha256: string;
  /** Approximate size, shown in the confirmation. */
  sizeMb: number;
}

export const WEB_IFC_WASM: WasmAsset = {
  label: 'IFC geometry engine (web-ifc)',
  package: 'web-ifc',
  version: '0.0.81',
  file: 'web-ifc.wasm',
  packagePath: 'web-ifc.wasm',
  sha256: '401f95450d584a8ccacfa7f59572c520e92c87cac3c5842479a7af2a9ecb7569',
  sizeMb: 1.7,
};

export const OCCT_WASM: WasmAsset = {
  label: 'STEP geometry engine (OpenCascade)',
  package: 'occt-import-js',
  version: '0.0.23',
  file: 'occt-import-js.wasm',
  packagePath: 'dist/occt-import-js.wasm',
  sha256: '33391fc9d94ea5c869a6718488bf0a9a464222bac9bdc764dfe1690cef281952',
  sizeMb: 7.3,
};

export function assetUrl(asset: WasmAsset): string {
  return `https://cdn.jsdelivr.net/npm/${asset.package}@${asset.version}/${asset.packagePath}`;
}

/** @throws when the bytes are not the exact file this version of the extension was built against. */
export function checkAsset(asset: WasmAsset, bytes: Uint8Array): void {
  if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
    throw new Error(`The downloaded ${asset.label} is damaged or not the expected file. Try again.`);
  }
}
