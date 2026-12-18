import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Loaded3dModel } from './index';
import type { Model3dFormat } from '../../shared/types3d';

/**
 * Loads a GLB or GLTF file.
 *
 * The bytes are fetched in the webview — the file never crosses the host
 * boundary, which keeps multi-hundred-MB models off the message channel.
 * A `.gltf` may point at sibling `.bin` buffers and textures: the resource
 * path below lets the loader fetch them from the same folder.
 */
export async function loadGltf(format: Model3dFormat, fileUri: string): Promise<Loaded3dModel> {
  const response = await fetch(fileUri);
  if (!response.ok) throw new Error(`Could not read the file (${response.status})`);
  const buffer = await response.arrayBuffer();

  // GLTFLoader detects the glTF magic bytes; a JSON file is handed over as text
  const isGlb = format === 'glb' || looksLikeGlb(buffer);
  const resourcePath = fileUri.slice(0, fileUri.lastIndexOf('/') + 1);
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(isGlb ? buffer : new TextDecoder().decode(buffer), resourcePath);

  const scene = gltf.scene;
  scene.traverse((node) => {
    const mesh = node as { isMesh?: boolean; material?: { side?: unknown }; frustumCulled?: boolean };
    // CAD exports often have inverted or open shells; two-sided drawing is the safe default
    if (mesh.isMesh && mesh.material && !Array.isArray(mesh.material)) {
      (mesh.material as { side?: number }).side = 2 /* THREE.DoubleSide */;
    }
  });

  const notes: string[] = [];
  if (gltf.animations?.length) notes.push(`${gltf.animations.length} animation(s) not played`);
  return { root: scene, notes };
}

function looksLikeGlb(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  return new Uint32Array(buffer.slice(0, 4))[0] === 0x46546c67; // 'glTF'
}
