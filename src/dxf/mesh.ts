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

/**
 * The entity's body, in file order: 91 subdivision level, 92 vertex count, that
 * many 10/20/30 triples, 93 length of the face list, then the list itself as
 * 90s — each face its corner count followed by its corners. Edges, creases and
 * per-face overrides come after and reuse 90, so both lists are read by length.
 */
function parseMesh(pairs: Pair[], blockName: string | null): RawMesh | null {
  const mesh: RawMesh = { layer: '0', inPaperSpace: false, blockName, vertices: [], faces: [] };

  let index = 0;
  let vertexCount = 0;
  for (; index < pairs.length && pairs[index][0] !== 10; index++) {
    const [code, value] = pairs[index];
    if (code === 5) mesh.handle = value;
    else if (code === 8) mesh.layer = value;
    else if (code === 62) mesh.colorIndex = Number(value);
    else if (code === 67) mesh.inPaperSpace = Number(value) === 1;
    else if (code === 92) vertexCount = Number(value);
  }

  while (index < pairs.length && mesh.vertices.length < vertexCount) {
    if (pairs[index][0] !== 10) {
      index++;
      continue;
    }
    // An unreadable vertex keeps its slot — the faces refer to vertices by position
    mesh.vertices.push({
      x: Number(pairs[index][1]),
      y: Number(pairs[index + 1]?.[1]),
      z: Number(pairs[index + 2]?.[1]),
    });
    index += 3;
  }

  while (index < pairs.length && pairs[index][0] !== 93) index++;
  const listLength = Number(pairs[index]?.[1] ?? 0);
  const list: number[] = [];
  for (index++; index < pairs.length && list.length < listLength && pairs[index][0] === 90; index++) {
    list.push(Number(pairs[index][1]));
  }

  for (let at = 0; at < list.length; ) {
    const size = list[at];
    if (!Number.isInteger(size) || size < 0) break;
    const face = list.slice(at + 1, at + 1 + size);
    if (size >= 3 && face.length === size) mesh.faces.push(face);
    at += 1 + size;
  }

  return mesh.vertices.length > 0 ? mesh : null;
}
