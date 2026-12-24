import type * as THREE from 'three';

/**
 * Stands a z-up model (DXF, STEP) upright in the y-up scene, so "Top" looks at
 * its plan and the grid lies under it. glTF and web-ifc output are y-up already.
 */
export function zUpToYUp(root: THREE.Object3D): void {
  root.rotation.x = -Math.PI / 2;
  root.updateMatrixWorld(true);
}
