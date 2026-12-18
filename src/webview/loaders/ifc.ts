import * as THREE from 'three';
import { IfcAPI } from 'web-ifc';
import type { Color, PlacedGeometry } from 'web-ifc';
import type { Loaded3dModel } from './index';

/**
 * Loads an IFC file. The geometry engine (web-ifc) is a WASM module downloaded
 * once into extension storage on first use, so the extension itself stays small.
 *
 * web-ifc parses and meshes the file inside its WASM heap; this module only
 * streams the finished triangles out into three.js buffers. The engine is kept
 * across opens — Init() fetches and compiles the wasm (the slow part), while
 * opening a model is comparatively cheap.
 */

/** web-ifc has no per-element style, or styles the element pure black: on the dark canvas such walls would vanish. */
const FALLBACK_COLOR = 0xb0b0b0;

let enginePromise: Promise<IfcAPI> | null = null;

function getEngine(engineUri: string): Promise<IfcAPI> {
  if (!enginePromise) {
    enginePromise = initEngine(engineUri).catch((err: unknown) => {
      // Don't remember a failed start — the next open should be able to retry.
      enginePromise = null;
      throw err;
    });
  }
  return enginePromise;
}

async function initEngine(engineUri: string): Promise<IfcAPI> {
  const api = new IfcAPI();
  // Init() fetches `${wasmPath}web-ifc.wasm`; with absolute=true that prefix is
  // used as-is, so the folder holding the host-provided wasm file makes Init()
  // fetch exactly the engineUri the host downloaded.
  api.SetWasmPath(engineUri.slice(0, engineUri.lastIndexOf('/') + 1), true);
  try {
    await api.Init();
  } catch (err) {
    throw new Error(`Could not start the IFC geometry engine (${err instanceof Error ? err.message : err})`);
  }
  return api;
}

export async function loadIfc(fileUri: string, engineUri: string): Promise<Loaded3dModel> {
  // One fetch, one buffer, one view — large BIM models are never copied wholesale.
  const response = await fetch(fileUri);
  if (!response.ok) throw new Error(`Could not read the IFC file (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());

  // Every STEP physical file opens with this header; checking a few bytes turns
  // "wrong file dropped on the viewer" into a plain sentence instead of a
  // parser crash reported later.
  if (!/^ISO-10303-21/i.test(new TextDecoder().decode(bytes.subarray(0, 32)).trimStart())) {
    throw new Error('This file is not an IFC file (IFC files start with ISO-10303-21).');
  }

  const api = await getEngine(engineUri);

  // Both a parse failure and an unsupported schema come back as -1; anything
  // worse throws inside the parser, and neither leaves the user a useful detail.
  let modelID: number;
  try {
    modelID = api.OpenModel(bytes, {
      // Survey-georeferenced buildings sit kilometres from the origin, where
      // float32 jitter makes geometry wobble; recentring on load avoids that.
      COORDINATE_TO_ORIGIN: true,
    });
  } catch {
    modelID = -1;
  }
  if (modelID === -1) {
    throw new Error('Could not read the IFC file — it may be damaged or not an IFC file.');
  }

  const group = new THREE.Group();
  const materials = new Map<string, THREE.MeshStandardMaterial>();
  let elements = 0;

  try {
    api.StreamAllMeshes(modelID, (mesh) => {
      elements++;
      for (let i = 0; i < mesh.geometries.size(); i++) {
        const placed = mesh.geometries.get(i);
        const part = buildPart(api, modelID, placed, materials);
        if (part) group.add(part);
      }
    });
  } finally {
    api.CloseModel(modelID);
  }

  if (group.children.length === 0) {
    throw new Error('This IFC file holds no mesh geometry (it may contain only metadata).');
  }

  return { root: group, notes: [`${elements} element(s)`] };
}

/**
 * Copies one placed geometry out of the WASM heap into a three.js mesh.
 *
 * The vertex buffer interleaves [px py pz nx ny nz]; it and the index buffer
 * are copied per call, but still belong to the parse — the geometry handle is
 * released right after, exactly how web-ifc's own streaming code does it.
 */
function buildPart(api: IfcAPI, modelID: number, placed: PlacedGeometry, materials: Map<string, THREE.MeshStandardMaterial>): THREE.Mesh | null {
  const raw = api.GetGeometry(modelID, placed.geometryExpressID);
  const interleaved = api.GetVertexArray(raw.GetVertexData(), raw.GetVertexDataSize());
  const index = api.GetIndexArray(raw.GetIndexData(), raw.GetIndexDataSize());
  raw.delete();
  if (interleaved.length === 0 || index.length === 0) return null;

  const vertices = interleaved.length / 6;
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  for (let v = 0; v < vertices; v++) {
    positions[v * 3] = interleaved[v * 6];
    positions[v * 3 + 1] = interleaved[v * 6 + 1];
    positions[v * 3 + 2] = interleaved[v * 6 + 2];
    normals[v * 3] = interleaved[v * 6 + 3];
    normals[v * 3 + 1] = interleaved[v * 6 + 4];
    normals[v * 3 + 2] = interleaved[v * 6 + 5];
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  // Each placed geometry carries its own placement; baking it in lets meshes
  // sit at the origin, which keeps raycasting and bounding boxes exact.
  geometry.applyMatrix4(new THREE.Matrix4().fromArray(placed.flatTransformation));

  return new THREE.Mesh(geometry, materialFor(placed, materials));
}

/**
 * One material per distinct colour, reused across elements — a building holds
 * hundreds of walls with the same finish, and one material each would mean one
 * shader program each.
 */
function materialFor(placed: PlacedGeometry, materials: Map<string, THREE.MeshStandardMaterial>): THREE.MeshStandardMaterial {
  const color = placed.hasColor ? usableColor(placed.color) : null;
  // 3 decimals is enough to tell IFC finishes apart and keeps the cache small.
  const key = color ? color.map((c) => Math.round(c * 1e3) / 1e3).join(',') : '';

  const cached = materials.get(key);
  if (cached) return cached;

  const material = new THREE.MeshStandardMaterial({
    // CAD exports often have open or inverted shells; two-sided is the safe default.
    side: THREE.DoubleSide,
    roughness: 0.85,
    metalness: 0,
  });
  if (color) {
    // IFC colours are sRGB; three works in linear, so convert instead of setting raw.
    material.color.setRGB(color[0], color[1], color[2], THREE.SRGBColorSpace);
    if (color[3] < 1) {
      material.transparent = true;
      material.opacity = color[3];
    }
  } else {
    material.color.setHex(FALLBACK_COLOR);
  }
  materials.set(key, material);
  return material;
}

/** web-ifc reports a neutral default for unstyled elements and pure black for others; both read as holes on the canvas. */
function usableColor(color: Color): [number, number, number, number] | null {
  if (color.x > 1e-3 || color.y > 1e-3 || color.z > 1e-3) return [color.x, color.y, color.z, color.w];
  return null;
}
