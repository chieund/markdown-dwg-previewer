import { Pair, toPairs } from './hatch';

/**
 * A MESH read straight out of the DXF text.
 *
 * dxf-parser has no reader for MESH — an entity type 3D models are built from
 * — and drops it before mapEntity ever sees it, so those models open blank.
 * This scanner recovers the mesh from the raw group codes, the same way
 * scanHatches recovers HATCH.
 */
export interface RawMesh {
  /** Entity handle (group 5), used to put the mesh back at its place in the draw order. */
  handle?: string;
  layer: string;
  colorIndex?: number;
  inPaperSpace: boolean;
  /** Name of the block holding this mesh, or null when it sits in ENTITIES. */
  blockName: string | null;
  /** Corner points with their z, in the order the file lists them. */
  vertices: { x: number; y: number; z: number }[];
  /** Faces as lists of indices into `vertices`. */
  faces: number[][];
}

export function scanMeshes(text: string): RawMesh[] {
  const pairs = toPairs(text);
  const meshes: RawMesh[] = [];

  let section: string | null = null;
  let blockName: string | null = null;

  for (let i = 0; i < pairs.length; i++) {
    const [code, value] = pairs[i];

    if (code === 0) {
      if (value === 'SECTION') {
        section = pairs[i + 1]?.[0] === 2 ? pairs[i + 1][1] : null;
      } else if (value === 'ENDSEC') {
        section = null;
        blockName = null;
      } else if (value === 'BLOCK') {
        blockName = nextValue(pairs, i, 2);
      } else if (value === 'ENDBLK') {
        blockName = null;
      } else if (value === 'MESH' && (section === 'ENTITIES' || section === 'BLOCKS')) {
        const end = findEntityEnd(pairs, i + 1);
        const mesh = parseMesh(pairs.slice(i + 1, end), section === 'BLOCKS' ? blockName : null);
        if (mesh) meshes.push(mesh);
        i = end - 1;
      }
    }
  }

  return meshes;
}

function nextValue(pairs: Pair[], from: number, code: number): string | null {
  const pair = pairs[from + 1];
  return pair && pair[0] === code ? pair[1] : null;
}

/** An entity ends at the next group-0 tag. */
function findEntityEnd(pairs: Pair[], from: number): number {
  for (let i = from; i < pairs.length; i++) {
    if (pairs[i][0] === 0) return i;
  }
  return pairs.length;
}

function parseMesh(pairs: Pair[], blockName: string | null): RawMesh | null {
  const mesh: RawMesh = { layer: '0', inPaperSpace: false, blockName, vertices: [], faces: [] };

  /** How many vertices (group 90) and faces (group 91) the entity declares. */
  let vertexCount = 0;
  let faceCount = 0;

  // The header ends at the first vertex coordinate — the face lists after the
  // vertices also use group 90, and their values must not overwrite the counts.
  let index = 0;
  while (index < pairs.length && pairs[index][0] !== 10) {
    const [code, value] = pairs[index];
    if (code === 0) return finish(mesh, faceCount);
    if (code === 5) mesh.handle = value;
    else if (code === 8) mesh.layer = value;
    else if (code === 62) mesh.colorIndex = Number(value);
    else if (code === 67) mesh.inPaperSpace = Number(value) === 1;
    else if (code === 90) vertexCount = Number(value);
    else if (code === 91) faceCount = Number(value);
    index++;
  }

  // The body is one stream: vertex coordinates as 10/20/30 triples first, then
  // the faces as runs of 90 — one count per face, then that many indices. The
  // value alone cannot tell a face index from a coordinate, so the declared
  // vertex count is what says where vertices end.
  while (index < pairs.length && mesh.vertices.length < vertexCount) {
    const [code] = pairs[index];
    if (code === 0) return finish(mesh, faceCount);
    if (code === 10) {
      const x = Number(pairs[index][1]);
      const y = Number(pairs[index + 1]?.[1]);
      const z = Number(pairs[index + 2]?.[1]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) mesh.vertices.push({ x, y, z });
      index += 3;
    } else {
      index++;
    }
  }

  /** -1 while the next 90 is a face's vertex count. */
  let pendingSize = -1;
  for (; index < pairs.length; index++) {
    const [code, raw] = pairs[index];
    if (code === 0) break;
    if (code !== 90) continue;
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    if (pendingSize < 0) {
      pendingSize = n;
      mesh.faces.push([]);
    } else if (mesh.faces[mesh.faces.length - 1].length < pendingSize) {
      mesh.faces[mesh.faces.length - 1].push(n);
      if (mesh.faces[mesh.faces.length - 1].length === pendingSize) pendingSize = -1;
    }
  }

  return finish(mesh, faceCount);
}

/** Keeps only complete faces, capped at the declared count; null when nothing was read. */
function finish(mesh: RawMesh, faceCount: number): RawMesh | null {
  mesh.faces = mesh.faces
    .filter((face) => face.length >= 3)
    .slice(0, faceCount > 0 ? faceCount : mesh.faces.length);
  return mesh.vertices.length > 0 || mesh.faces.length > 0 ? mesh : null;
}
