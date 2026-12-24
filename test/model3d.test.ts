import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanMeshes } from '../src/dxf/mesh';
import { parseDxf } from '../src/dxf/parseDxf';

const dxf = (...lines: string[]) => lines.join('\n');

/** A 3D DXF: one MESH (a single quad), one 3DFACE and a 3D polyline with an elevation. */
const meshDxf = dxf(
  '0', 'SECTION',
  '2', 'ENTITIES',
  // A MESH of one quad, laid out as AutoCAD writes it: 91 subdivision level,
  // 92 vertex count, 93 length of the face list, 94 edges, 95 creases
  '0', 'MESH',
  '8', 'ROOF',
  '62', '3',
  '100', 'AcDbSubDMesh',
  '71', '2',
  '72', '0',
  '91', '0',
  '92', '4',
  '10', '0.0', '20', '0.0', '30', '3.5',
  '10', '10.0', '20', '0.0', '30', '3.5',
  '10', '10.0', '20', '10.0', '30', '3.5',
  '10', '0.0', '20', '10.0', '30', '3.5',
  '93', '5',
  '90', '4',
  '90', '0',
  '90', '1',
  '90', '2',
  '90', '3',
  '94', '4',
  '90', '0', '90', '1',
  '90', '1', '90', '2',
  '90', '2', '90', '3',
  '90', '3', '90', '0',
  '95', '4',
  '140', '0.0', '140', '0.0', '140', '0.0', '140', '0.0',
  '90', '0',
  // A 3DFACE, four corners
  '0', '3DFACE',
  '8', 'SLAB',
  '10', '0.0', '20', '0.0', '30', '0.0',
  '11', '5.0', '21', '0.0', '31', '0.0',
  '12', '5.0', '22', '5.0', '31', '0.0',
  '13', '0.0', '23', '5.0', '30', '0.0',
  // A 3D polyline (flag bit 8) with an elevation
  '0', 'POLYLINE',
  '8', 'RIDGE',
  '70', '8',
  '0', 'VERTEX',
  '8', 'RIDGE',
  '10', '0.0', '20', '0.0', '30', '3.5',
  '0', 'VERTEX',
  '8', 'RIDGE',
  '10', '10.0', '20', '0.0', '30', '4.0',
  '0', 'SEQEND',
  '0', 'ENDSEC',
  '0', 'EOF'
);

test('a MESH entity is recovered from raw group codes', () => {
  const meshes = scanMeshes(meshDxf);
  assert.equal(meshes.length, 1);
  assert.equal(meshes[0].layer, 'ROOF');
  assert.equal(meshes[0].colorIndex, 3);
  assert.equal(meshes[0].vertices.length, 4);
  assert.deepEqual(meshes[0].faces, [[0, 1, 2, 3]]);
});

test('parsed 3D content rides along with the 2D pages', () => {
  const parsed = parseDxf(meshDxf);
  const payload = parsed.model3d;
  assert.ok(payload, 'a file with 3D content produces a 3D payload');
  assert.ok(payload.meshes.length >= 3, 'the mesh, the 3DFACE and the 3D polyline all arrive');

  // The MESH quad arrives as triangles with the entity's colour (ACI 3 = green)
  const quad = payload.meshes.find((m) => m.color?.join() === '0,1,0');
  assert.ok(quad, 'the quad face arrives as one triangle pair');
  assert.equal(quad.positions.length, 4 * 3);
  assert.ok(payload.meshes.some((m) => m.lines), 'the 3D polyline arrives as segments');

  // z survives: every vertex of the roof quad sits at 3.5
  const zs = quad!.positions.filter((_, i) => i % 3 === 2);
  assert.ok(zs.every((z) => z === 3.5), 'the mesh keeps its elevation');
});

test('the 2D view still draws MESH face outlines', () => {
  const parsed = parseDxf(meshDxf);
  const outlines = parsed.pages[0].entities.filter((e) => e.type === 'POLYLINE');
  assert.ok(outlines.length >= 1, 'the quad is drawn as a closed polyline in 2D');
  // Flat on the sheet: the projection keeps x and y only
  const first = outlines[0] as { points: { x: number; y: number }[] };
  assert.equal(first.points.length, 4);
});

test('a file with no 3D content produces no 3D payload', () => {
  const parsed = parseDxf(
    dxf(
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'LINE',
      '8', 'WALL',
      '10', '0.0', '20', '0.0',
      '11', '10.0', '21', '0.0',
      '0', 'ENDSEC',
      '0', 'EOF'
    )
  );
  assert.equal(parsed.model3d, undefined);
});

/** A drawing with the given blocks and model-space entities, each a flat list of group codes and values. */
const drawing = (blocks: string[], entities: string[]) =>
  dxf('0', 'SECTION', '2', 'BLOCKS', ...blocks, '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...entities, '0', 'ENDSEC', '0', 'EOF');
const block = (name: string, base: [number, number], ...content: string[]) => [
  '0', 'BLOCK', '8', '0', '2', name, '70', '0', '10', `${base[0]}`, '20', `${base[1]}`, '30', '0', ...content, '0', 'ENDBLK', '8', '0',
];
const insert = (name: string, x: number, y: number, rotation: number, ...more: string[]) => [
  '0', 'INSERT', '8', '0', '2', name, '10', `${x}`, '20', `${y}`, '30', '0', '50', `${rotation}`, ...more,
];
/** A line at z = 5 from (1,0) to (2,0). */
const raisedLine = ['0', 'LINE', '8', '0', '10', '1', '20', '0', '30', '5', '11', '2', '21', '0', '31', '5'];

function assertPositions(text: string, expected: number[]): void {
  const actual = parseDxf(text).model3d?.meshes[0].positions ?? [];
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${actual} should be ${expected}`));
}

test('3D: a rotated insert turns about its block base point', () => {
  assertPositions(drawing(block('B', [1, 0], ...raisedLine), insert('B', 100, 0, 90)), [100, 0, 5, 100, 1, 5]);
});

test('3D: a nested insert is placed inside its rotated parent', () => {
  assertPositions(
    drawing([...block('B', [0, 0], ...raisedLine), ...block('O', [0, 0], ...insert('B', 10, 0, 0))], insert('O', 100, 0, 90)),
    [100, 11, 5, 100, 12, 5]
  );
});

test('3D: the columns of a rotated insert array follow the rotation', () => {
  assertPositions(
    drawing(block('B', [0, 0], ...raisedLine), insert('B', 0, 0, 90, '70', '2', '71', '1', '44', '10', '45', '0')),
    [0, 1, 5, 0, 2, 5, 0, 11, 5, 0, 12, 5]
  );
});

test('3D: a mirrored insert (extrusion 0,0,-1) is placed in its own coordinate system', () => {
  assertPositions(
    drawing(block('B', [0, 0], ...raisedLine), insert('B', 10, 0, 0, '210', '0', '220', '0', '230', '-1')),
    [-11, 0, -5, -12, 0, -5]
  );
});

test('3D: a mesh face with more than four corners is filled completely', () => {
  const corners = [[0, 0], [2, 0], [3, 1], [2, 2], [0, 2], [-1, 1]];
  const parsed = parseDxf(
    drawing([], [
      '0', 'MESH', '8', '0', '91', '0', '92', '6',
      ...corners.flatMap(([x, y]) => ['10', `${x}`, '20', `${y}`, '30', '1']),
      '93', '7', '90', '6', ...corners.flatMap((_, i) => ['90', `${i}`]), '94', '0', '95', '0',
    ])
  );
  assert.equal(parsed.model3d?.meshes[0].indices?.length, 4 * 3);
});

test('3D: a huge insert array stops at the limit instead of hanging', () => {
  const started = Date.now();
  // 90 million copies, far past the limit
  const parsed = parseDxf(drawing(block('B', [0, 0], ...raisedLine), insert('B', 0, 0, 0, '70', '30000', '71', '3000', '44', '1', '45', '1')));
  assert.equal(parsed.model3d?.truncated, true);
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`);
});
