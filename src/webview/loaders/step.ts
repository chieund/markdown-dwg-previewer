import * as THREE from 'three';
import occtimportjs from './occt-import-js.browser';
import type { OcctMesh, OcctReadStepResult } from './occt-import-js.browser';
import type { Loaded3dModel } from './index';
import { zUpToYUp } from '../orient';

/** Mid gray, so solids without an assigned color still read on the dark canvas. */
const FALLBACK_COLOR = 0xb0b0b0;

/**
 * Loads a STEP file. The geometry engine (OpenCascade via occt-import-js) is a
 * WASM module downloaded once into extension storage on first use, so the
 * extension itself stays small.
 *
 * The engine's JS glue is vendored (`occt-import-js.browser.js`) because the
 * npm copy cannot bundle for the browser; see the header there.
 */
export async function loadStep(fileUri: string, engineUri: string): Promise<Loaded3dModel> {
  const response = await fetch(fileUri);
  if (!response.ok) throw new Error(`Could not read the file (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());

  // ~95 KB of glue plus a ~7 MB WASM download, paid only when a STEP file is
  // actually opened — never at webview startup. locateFile gets the bare wasm
  // file name and answers with the stored copy's webview URI.
  const occt = await occtimportjs({ locateFile: () => engineUri });

  // ReadStepFile is synchronous and can take seconds on large assemblies; this
  // lets the loading spinner paint before the thread is handed over.
  await new Promise((resolve) => setTimeout(resolve, 30));

  let result: OcctReadStepResult;
  try {
    result = occt.ReadStepFile(bytes, null);
  } catch {
    // A wasm-level abort (corrupt file, out of memory) throws instead of
    // returning success: false.
    throw new Error('Could not parse this STEP file.');
  }
  if (!result.success) {
    throw new Error('Could not parse this STEP file.');
  }

  // The STEP node tree matters less than the solids, so the meshes go flat
  // into one group — the viewer fits bounds anyway.
  const root = new THREE.Group();
  let bodies = 0;
  for (const occtMesh of result.meshes) {
    if (!occtMesh.attributes.position.array.length) continue;
    root.add(buildMesh(occtMesh));
    bodies++;
  }
  if (!bodies) {
    throw new Error('This STEP file holds no solid geometry (it may contain only wireframe or metadata).');
  }

  zUpToYUp(root);
  const notes = [`${bodies} ${bodies === 1 ? 'body' : 'bodies'}`];
  return { root, notes };
}

function buildMesh(occtMesh: OcctMesh): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(occtMesh.attributes.position.array, 3));
  if (occtMesh.attributes.normal) {
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(occtMesh.attributes.normal.array, 3));
  } else {
    // OCCT tessellates with normals in practice; flat shading beats a black model if not
    geometry.computeVertexNormals();
  }
  geometry.setIndex(occtMesh.index.array);

  const material = new THREE.MeshStandardMaterial({
    color: occtMesh.color ? new THREE.Color(occtMesh.color[0], occtMesh.color[1], occtMesh.color[2]) : FALLBACK_COLOR,
    roughness: 0.85,
    metalness: 0,
    // STEP shells are not guaranteed to be consistently wound
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  if (occtMesh.name) mesh.name = occtMesh.name;
  return mesh;
}
