import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanMeshes } from '../src/dxf/mesh';
import { parseDxf } from '../src/dxf/parseDxf';

const dxf = (...lines: string[]) => lines.join('\n');

/** A 3D DXF: one MESH (a single quad), one 3DFACE and a 3D polyline with an elevation. */
const meshDxf = dxf(
  '0', 'SECTION',
  '2', 'ENTITIES',
  // A MESH of one quad, indices 0-based after the vertex count
  '0', 'MESH',
  '8', 'ROOF',
  '62', '3',
  '90', '4',
  '91', '1',
  '10', '0.0', '20', '0.0', '30', '3.5',
  '10', '10.0', '20', '0.0', '30', '3.5',
  '10', '10.0', '20', '10.0', '30', '3.5',
  '10', '0.0', '20', '10.0', '30', '3.5',
  '90', '4',
  '90', '0',
  '90', '1',
  '90', '2',
  '90', '3',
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
  const quad = payload.meshes.find((m) => !m.lines && m.positions.length === 4 * 3);
  assert.ok(quad, 'the quad face arrives as one triangle pair');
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
