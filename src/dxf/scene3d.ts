import type { IEntity, IInsertEntity } from 'dxf-parser';
import type { Model3dMesh, Model3dPayload } from '../shared/types3d';
import type { ParseContext } from './parseDxf';
import { resolveColor, resolveLayer } from './parseDxf';

/**
 * Collects the 3D content of a DXF file — the geometry the 2D pipeline
 * projects flat — into a wireframe-and-facets payload for the 3D view.
 *
 * The 2D walk stays untouched: this is a second pass over the same raw model
 * space entities, so nothing about a drawing's sheets changes because it also
 * holds 3D. Facets (3DFACE, MESH, polyface meshes) become triangle soup, 3D
 * linework becomes segment pairs, INSERTs are expanded with a real 3D
 * placement (the 2D expandInsert cannot carry z).
 */

/** Facets one 3D payload may hold — past this the model is cut short rather than the webview choked. */
const MAX_TRIANGLES = 300_000;
/** Linework segments one payload may hold. */
const MAX_SEGMENTS = 600_000;
/** Raw entities the collector may visit, mirroring the 2D walk's visit budget. */
const MAX_VISITS = 2_000_000;

/** How an INSERT (or a chain of them) places block geometry in space. */
interface Placement {
  ox: number;
  oy: number;
  oz: number;
  sx: number;
  sy: number;
  sz: number;
  /** Radians about z. */
  rotZ: number;
}

interface FaceBucket {
  positions: number[];
  indices: number[];
  vertices: number;
  color: [number, number, number];
}

interface LineBucket {
  positions: number[];
  color: [number, number, number];
}

interface Acc {
  faces: Map<string, FaceBucket>;
  lines: Map<string, LineBucket>;
  triangles: number;
  segments: number;
  visited: number;
  truncated: boolean;
}

/** The z of a point that dxf-parser left without one. */
const Z_OF = (p: { z?: number }) => (typeof p.z === 'number' && Number.isFinite(p.z) ? p.z : 0);

export function collect3dModel(entities: IEntity[], context: ParseContext): Model3dPayload | undefined {
  const acc: Acc = { faces: new Map(), lines: new Map(), triangles: 0, segments: 0, visited: 0, truncated: false };
  for (const raw of entities) walk(raw, context, [], null, 0, acc);
  if (acc.faces.size === 0 && acc.lines.size === 0) return undefined;

  const meshes: Model3dMesh[] = [];
  for (const bucket of acc.faces.values()) {
    if (bucket.indices.length >= 3) {
      meshes.push({ positions: bucket.positions, indices: bucket.indices, color: bucket.color });
    }
  }
  for (const bucket of acc.lines.values()) {
    if (bucket.positions.length >= 6) {
      meshes.push({ positions: bucket.positions, color: bucket.color, lines: true });
    }
  }
  if (meshes.length === 0) return undefined;

  const payload: Model3dPayload = { meshes };
  if (acc.truncated) payload.truncated = true;
  return payload;
}

function walk(
  raw: IEntity,
  context: ParseContext,
  placements: Placement[],
  host: { layer: string; color: string } | null,
  depth: number,
  acc: Acc
): void {
  if (acc.truncated) return;
  if (++acc.visited > MAX_VISITS) {
    acc.truncated = true;
    return;
  }
  if ((raw as IEntity & { visible?: boolean }).visible === false) return;

  const layer = resolveLayer(raw, host);
  const colorHex = resolveColor(raw, layer, context, host?.color ?? null);
  const color = hexToRgb(colorHex);
  const place = (x: number, y: number, z: number): [number, number, number] => {
    // Innermost placement first: block space → its insert → the outer ones → world
    let [px, py, pz] = [x, y, z];
    for (let i = placements.length - 1; i >= 0; i--) {
      const t = placements[i];
      px *= t.sx;
      py *= t.sy;
      pz *= t.sz;
      if (t.rotZ !== 0) {
        const cos = Math.cos(t.rotZ);
        const sin = Math.sin(t.rotZ);
        const rx = px * cos - py * sin;
        py = px * sin + py * cos;
        px = rx;
      }
      px += t.ox;
      py += t.oy;
      pz += t.oz;
    }
    return [px, py, pz];
  };

  switch (raw.type) {
    case 'INSERT':
      expandInsert3d(raw as IInsertEntity, context, placements, { layer, color: colorHex }, depth, acc);
      return;

    case '3DFACE': {
      const corners = (raw as { vertices?: { x: number; y: number; z?: number }[] }).vertices ?? [];
      const world = corners.map((p) => place(p.x, p.y, Z_OF(p)));
      addFacet(world, color, acc);
      return;
    }

    case 'MESH': {
      // Injected by scanMeshes; dxf-parser itself drops MESH entities.
      const mesh = raw as unknown as { vertices?: { x: number; y: number; z?: number }[]; faces?: number[][] };
      const verts = mesh.vertices ?? [];
      for (const face of mesh.faces ?? []) {
        // MESH indices are 0-based; a file using 1-based shows up as an index
        // one past the end, which is reinterpreted rather than dropped.
        const shift = face.some((i) => i >= verts.length) && face.every((i) => i >= 1) ? 1 : 0;
        const world = face
          .map((i) => verts[i - shift])
          .filter((p): p is { x: number; y: number; z?: number } => !!p)
          .map((p) => place(p.x, p.y, Z_OF(p)));
        addFacet(world, color, acc);
      }
      return;
    }

    case 'LINE': {
      const vertices = (raw as { vertices?: { x: number; y: number; z?: number }[] }).vertices ?? [];
      if (vertices.length < 2) return;
      const [a, b] = vertices;
      if (Z_OF(a) === 0 && Z_OF(b) === 0) return; // flat linework belongs to the 2D view
      addSegment(place(a.x, a.y, Z_OF(a)), place(b.x, b.y, Z_OF(b)), color, acc);
      return;
    }

    case 'POLYLINE': {
      const e = raw as {
        is3dPolyline?: boolean;
        isPolyfaceMesh?: boolean;
        is3dPolygonMesh?: boolean;
        shape?: boolean;
        vertices?: {
          x: number;
          y: number;
          z?: number;
          polyfaceMeshVertex?: boolean;
          faceA?: number;
          faceB?: number;
          faceC?: number;
          faceD?: number;
        }[];
      };
      const vertices = e.vertices ?? [];

      if (e.isPolyfaceMesh) {
        // Face records carry 1-based corner indices into the vertex list; a
        // negative index hides that edge in AutoCAD's shading, which a facet
        // soup ignores.
        for (const vertex of vertices) {
          if (!vertex.polyfaceMeshVertex) continue;
          const corners = [vertex.faceA, vertex.faceB, vertex.faceC, vertex.faceD]
            .filter((f): f is number => typeof f === 'number' && f !== 0)
            .map((f) => vertices[Math.abs(f) - 1])
            .filter((p): p is { x: number; y: number; z?: number } => !!p);
          addFacet(
            corners.map((p) => place(p.x, p.y, Z_OF(p))),
            color,
            acc
          );
        }
        return;
      }

      if (e.is3dPolygonMesh) {
        // dxf-parser drops the M/N counts that connect the vertex grid, so the
        // quads cannot be rebuilt here.
        return;
      }

      const anyZ = vertices.some((p) => Z_OF(p) !== 0);
      if (!e.is3dPolyline && !anyZ) return; // flat linework belongs to the 2D view
      const points = vertices.map((p) => place(p.x, p.y, Z_OF(p)));
      for (let i = 0; i + 1 < points.length; i++) addSegment(points[i], points[i + 1], color, acc);
      if (e.shape && points.length > 2) addSegment(points[points.length - 1], points[0], color, acc);
      return;
    }

    default:
      return;
  }
}

function expandInsert3d(
  insert: IInsertEntity,
  context: ParseContext,
  placements: Placement[],
  host: { layer: string; color: string },
  depth: number,
  acc: Acc
): void {
  if (depth >= 16) return;
  const block = context.blocks[insert.name];
  if (!block?.entities?.length) return;

  const sx = insert.xScale ?? 1;
  const sy = insert.yScale ?? 1;
  const sz = (insert as unknown as { zScale?: number }).zScale ?? 1;
  const rotZ = ((insert.rotation ?? 0) * Math.PI) / 180;
  const px = insert.position?.x ?? 0;
  const py = insert.position?.y ?? 0;
  const pz = Z_OF(insert.position ?? {});

  // A grid of copies walks the same spacing rule the 2D expansion uses
  const columns = Math.max(1, insert.columnCount ?? 1);
  const rows = Math.max(1, insert.rowCount ?? 1);
  const columnSpacing = insert.columnSpacing ?? 0;
  const rowSpacing = insert.rowSpacing ?? 0;

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const placement: Placement = {
        ox: px + column * columnSpacing * sx,
        oy: py + row * rowSpacing * sy,
        oz: pz,
        sx,
        sy,
        sz,
        rotZ,
      };
      // The block's base point is what the INSERT pins to the position
      const base = block.position ?? { x: 0, y: 0 };
      const shift: Placement = { ox: -base.x, oy: -base.y, oz: -Z_OF(base), sx: 1, sy: 1, sz: 1, rotZ: 0 };
      for (const raw of block.entities) {
        walk(raw, context, [shift, placement, ...placements], host, depth + 1, acc);
      }
    }
  }
}

/** Adds one facet (a 3- or 4-corner loop) as one or two triangles. */
function addFacet(world: [number, number, number][], color: [number, number, number], acc: Acc): void {
  if (world.length === 4 && samePoint(world[2], world[3])) world = world.slice(0, 3);
  if (world.length < 3) return;
  if (acc.triangles + (world.length === 3 ? 1 : 2) > MAX_TRIANGLES) {
    acc.truncated = true;
    return;
  }
  const bucket = faceBucket(color, acc);
  const base = bucket.vertices;
  for (const [x, y, z] of world) bucket.positions.push(x, y, z);
  bucket.vertices += world.length;
  if (world.length === 3) {
    bucket.indices.push(base, base + 1, base + 2);
    acc.triangles += 1;
  } else {
    bucket.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    acc.triangles += 2;
  }
}

function addSegment(a: [number, number, number], b: [number, number, number], color: [number, number, number], acc: Acc): void {
  if (acc.segments + 1 > MAX_SEGMENTS) {
    acc.truncated = true;
    return;
  }
  const bucket = lineBucket(color, acc);
  bucket.positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  acc.segments += 1;
}

function faceBucket(color: [number, number, number], acc: Acc): FaceBucket {
  const key = color.join(',');
  let bucket = acc.faces.get(key);
  if (!bucket) {
    bucket = { positions: [], indices: [], vertices: 0, color };
    acc.faces.set(key, bucket);
  }
  return bucket;
}

function lineBucket(color: [number, number, number], acc: Acc): LineBucket {
  const key = color.join(',');
  let bucket = acc.lines.get(key);
  if (!bucket) {
    bucket = { positions: [], color };
    acc.lines.set(key, bucket);
  }
  return bucket;
}

function samePoint(a: [number, number, number], b: [number, number, number]): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** '#rrggbb' → rgb 0..1, the wire format's color. Unparseable colors stay gray. */
function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  if (!Number.isFinite(value) || hex.length !== 7) return [0.72, 0.72, 0.72];
  return [((value >> 16) & 0xff) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255];
}
