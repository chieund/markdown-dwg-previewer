import * as THREE from 'three';
import type { Model3dMesh } from '../../shared/types3d';
import { zUpToYUp } from '../orient';

/**
 * Builds three.js objects from the host's inline 3D geometry (DXF 3D content).
 *
 * Colors arrive per face, so the vertex buffer carries each face's color
 * repeated across its corners — `vertexColors` paints it without one material
 * per face. Wireframe chunks become line segments instead.
 */
export function buildInline3d(meshes: Model3dMesh[]): THREE.Group {
  const group = new THREE.Group();
  const origin = firstPoint(meshes);
  for (const mesh of meshes) {
    if (!Array.isArray(mesh.positions) || mesh.positions.length < 3) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(relativeTo(origin, mesh.positions), 3));
    if (mesh.indices && mesh.indices.length > 0) geometry.setIndex(mesh.indices);

    if (mesh.lines) {
      segmentize(geometry);
      const material = new THREE.LineBasicMaterial({ vertexColors: hasVertexColors(mesh) });
      applyColors(material, geometry, mesh, 2);
      group.add(new THREE.LineSegments(geometry, material));
    } else {
      geometry.computeVertexNormals();
      const material = new THREE.MeshStandardMaterial({
        vertexColors: hasVertexColors(mesh),
        roughness: 0.85,
        metalness: 0,
        flatShading: true,
        side: THREE.DoubleSide,
      });
      applyColors(material, geometry, mesh, 3);
      group.add(new THREE.Mesh(geometry, material));
    }
  }
  zUpToYUp(group);
  return group;
}

function firstPoint(meshes: Model3dMesh[]): number[] {
  return meshes.find((mesh) => Array.isArray(mesh.positions) && mesh.positions.length >= 3)?.positions.slice(0, 3) ?? [0, 0, 0];
}

/**
 * Moves the model next to the origin before it is stored as float32: survey
 * coordinates run to millions, where float32 cannot tell neighbouring points apart.
 */
function relativeTo(origin: number[], positions: number[]): Float32Array {
  return Float32Array.from(positions, (value, i) => value - origin[i % 3]);
}

/** Whether any per-element colors will arrive, so the material knows to read them. */
function hasVertexColors(mesh: Model3dMesh): boolean {
  if (mesh.color) return false; // a single color goes to material.color
  const perElement = mesh.lines ? 2 : 3;
  if (mesh.faceColors && mesh.faceColors.length > 0) return true;
  // Colors may also arrive per vertex already (color == positions length)
  return mesh.positions && mesh.color === undefined && (mesh.faceColors?.length ?? 0) === mesh.positions.length;
}

/** Writes `color`/`faceColors` into geometry vertex colors, or onto the material as one color. */
function applyColors(material: THREE.Material & { color: THREE.Color; vertexColors: boolean }, geometry: THREE.BufferGeometry, mesh: Model3dMesh, cornersPerElement: number): void {
  if (mesh.color) {
    material.color.setRGB(mesh.color[0], mesh.color[1], mesh.color[2]);
    return;
  }
  const perElement = cornersPerElement;
  if (mesh.faceColors && mesh.faceColors.length > 0) {
    const faces = mesh.faceColors.length / 3;
    const expanded = new Float32Array(geometry.getAttribute('position').count * 3);
    if (mesh.indices && mesh.indices.length > 0) {
      // One color per indexed triangle, repeated across its three corners
      for (let face = 0; face < faces; face++) {
        const r = mesh.faceColors[face * 3];
        const g = mesh.faceColors[face * 3 + 1];
        const b = mesh.faceColors[face * 3 + 2];
        for (let corner = 0; corner < 3; corner++) {
          const vertex = mesh.indices[face * 3 + corner] ?? 0;
          expanded[vertex * 3] = r;
          expanded[vertex * 3 + 1] = g;
          expanded[vertex * 3 + 2] = b;
        }
      }
    } else {
      for (let face = 0; face * perElement * 3 < expanded.length; face++) {
        const r = mesh.faceColors[face * 3] ?? 0.8;
        const g = mesh.faceColors[face * 3 + 1] ?? 0.8;
        const b = mesh.faceColors[face * 3 + 2] ?? 0.8;
        for (let corner = 0; corner < perElement; corner++) {
          const at = (face * perElement + corner) * 3;
          expanded[at] = r;
          expanded[at + 1] = g;
          expanded[at + 2] = b;
        }
      }
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(expanded, 3));
    material.vertexColors = true;
  }
}

/** Turns an indexed position buffer into segment pairs for LineSegments. */
function segmentize(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute('position');
  if (!geometry.index) return;
  // An indexed line chunk holds point pairs; expand indices to a plain pair list
  const index = geometry.index;
  const segments: number[] = [];
  for (let i = 0; i + 1 < index.count; i += 2) {
    for (const at of [index.getX(i), index.getX(i + 1)]) {
      segments.push(position.getX(at), position.getY(at), position.getZ(at));
    }
  }
  const expanded = new THREE.BufferGeometry();
  expanded.setAttribute('position', new THREE.Float32BufferAttribute(segments, 3));
  expanded.setAttribute('color', geometry.getAttribute('color') ?? new THREE.BufferAttribute(new Float32Array(0), 3));
  geometry.copy(expanded);
  geometry.setIndex(null);
}
