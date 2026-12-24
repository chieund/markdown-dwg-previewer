import type * as THREE from 'three';

/** Flips every mesh under `root` between solid and wireframe; returns whether wireframe is now on. */
export function toggleWireframe(root: THREE.Object3D): boolean {
  const materials: THREE.MeshStandardMaterial[] = [];
  root.traverse((node) => {
    const material = (node as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return;
    for (const m of Array.isArray(material) ? material : [material]) {
      if ('wireframe' in m) materials.push(m as THREE.MeshStandardMaterial);
    }
  });
  const on = materials.some((m) => !m.wireframe);
  for (const m of materials) m.wireframe = on;
  return on;
}
