import type { IEntity, IInsertEntity } from 'dxf-parser';
import type { Model3dMesh, Model3dPayload } from '../shared/types3d';
import type { ParseContext } from './parseDxf';
import { resolveColor, resolveLayer } from './parseDxf';
import { extrusionAxes } from './matrix';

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

type Vec3 = [number, number, number];

/** Block space → world: where the block's x, y and z axes point, and where its origin lands. */
interface Placement {
  x: Vec3;
  y: Vec3;
  z: Vec3;
  origin: Vec3;
}

const WORLD: Placement = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], origin: [0, 0, 0] };

/** Turns a direction by the placement, without moving it. */
function direct(t: Placement, [x, y, z]: Vec3): Vec3 {
  return [
    t.x[0] * x + t.y[0] * y + t.z[0] * z,
    t.x[1] * x + t.y[1] * y + t.z[1] * z,
    t.x[2] * x + t.y[2] * y + t.z[2] * z,
  ];
}

function apply(t: Placement, point: Vec3): Vec3 {
  const [x, y, z] = direct(t, point);
  return [x + t.origin[0], y + t.origin[1], z + t.origin[2]];
}

/** The placement that applies `inner` first, then `outer`. */
function compose(outer: Placement, inner: Placement): Placement {
  return {
    x: direct(outer, inner.x),
    y: direct(outer, inner.y),
    z: direct(outer, inner.z),
    origin: apply(outer, inner.origin),
  };
}

interface FaceBucket {
  positions: number[];
  indices: number[];
  vertices: number;
  color: Vec3;
}

interface LineBucket {
  positions: number[];
  color: Vec3;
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
  for (const raw of entities) walk(raw, context, WORLD, null, 0, acc);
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
  placement: Placement,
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
  const place = (x: number, y: number, z: number): Vec3 => apply(placement, [x, y, z]);

  switch (raw.type) {
    case 'INSERT':
      expandInsert3d(raw as IInsertEntity, context, placement, { layer, color: colorHex }, depth, acc);
      return;

    case '3DFACE': {
      const corners = (raw as { vertices?: { x: number; y: number; z?: number }[] }).vertices ?? [];
      // dxf-parser appends an empty corner after the real ones
      const world = corners
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => place(p.x, p.y, Z_OF(p)));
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
  placement: Placement,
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
  const rotation = ((insert.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const base = block.position ?? { x: 0, y: 0 };

  // A mirrored INSERT gives its position and rotation in its own coordinate system
  const axes = extrusionAxes(insert.extrusionDirection);
  const outer = axes
    ? compose(placement, {
        x: [axes.x.x, axes.x.y, axes.x.z],
        y: [axes.y.x, axes.y.y, axes.y.z],
        z: [axes.z.x, axes.z.y, axes.z.z],
        origin: [0, 0, 0],
      })
    : placement;
  /** Rotated and moved to the insertion point; the grid and the block live in here. */
  const turned = compose(outer, {
    x: [cos, sin, 0],
    y: [-sin, cos, 0],
    z: [0, 0, 1],
    origin: [insert.position?.x ?? 0, insert.position?.y ?? 0, Z_OF(insert.position ?? {})],
  });

  // A grid of copies walks the same spacing rule the 2D expansion uses
  const columns = Math.max(1, insert.columnCount ?? 1);
  const rows = Math.max(1, insert.rowCount ?? 1);
  const columnSpacing = insert.columnSpacing ?? 0;
  const rowSpacing = insert.rowSpacing ?? 0;

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const copy = compose(turned, {
        x: [sx, 0, 0],
        y: [0, sy, 0],
        z: [0, 0, sz],
        // The block's base point is what the INSERT pins to the position
        origin: [column * columnSpacing - base.x * sx, row * rowSpacing - base.y * sy, -Z_OF(base) * sz],
      });
      for (const raw of block.entities) walk(raw, context, copy, host, depth + 1, acc);
      if (acc.truncated) return;
    }
  }
}

/** Adds one facet as a fan of triangles: one for three corners, two for four, and so on. */
function addFacet(world: Vec3[], color: Vec3, acc: Acc): void {
  if (world.length === 4 && samePoint(world[2], world[3])) world = world.slice(0, 3);
  if (world.length < 3 || !world.every((p) => p.every(Number.isFinite))) return;
  const triangles = world.length - 2;
  if (acc.triangles + triangles > MAX_TRIANGLES) {
    acc.truncated = true;
    return;
  }
  const bucket = faceBucket(color, acc);
  const base = bucket.vertices;
  for (const [x, y, z] of world) bucket.positions.push(x, y, z);
  bucket.vertices += world.length;
  for (let i = 1; i <= triangles; i++) bucket.indices.push(base, base + i, base + i + 1);
  acc.triangles += triangles;
}

function addSegment(a: Vec3, b: Vec3, color: Vec3, acc: Acc): void {
  if (acc.segments + 1 > MAX_SEGMENTS) {
    acc.truncated = true;
    return;
  }
  const bucket = lineBucket(color, acc);
  bucket.positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  acc.segments += 1;
}

function faceBucket(color: Vec3, acc: Acc): FaceBucket {
  const key = color.join(',');
  let bucket = acc.faces.get(key);
  if (!bucket) {
    bucket = { positions: [], indices: [], vertices: 0, color };
    acc.faces.set(key, bucket);
  }
  return bucket;
}

function lineBucket(color: Vec3, acc: Acc): LineBucket {
  const key = color.join(',');
  let bucket = acc.lines.get(key);
  if (!bucket) {
    bucket = { positions: [], color };
    acc.lines.set(key, bucket);
  }
  return bucket;
}

function samePoint(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** '#rrggbb' → rgb 0..1, the wire format's color. Unparseable colors stay gray. */
function hexToRgb(hex: string): Vec3 {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  if (!Number.isFinite(value) || hex.length !== 7) return [0.72, 0.72, 0.72];
  return [((value >> 16) & 0xff) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255];
}
