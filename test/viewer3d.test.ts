import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import * as THREE from 'three';
import { webviewCsp } from '../src/webviewCsp';
import { toggleWireframe } from '../src/webview/wireframe';
import { checkAsset, OCCT_WASM, WEB_IFC_WASM } from '../src/threeD/assets';
import { buildInline3d } from '../src/webview/loaders/inline3d';

const repo = path.resolve(__dirname, '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(repo, ...parts));

test('the page may fetch the blob: and data: URLs glTF textures and buffers are read through', () => {
  const connect = webviewCsp('vscode-resource:').split(';').find((d) => d.trim().startsWith('connect-src'));
  assert.deepEqual(connect?.trim().split(' ').sort(), ['blob:', 'connect-src', 'data:', 'vscode-resource:']);
});

test('the page never allows evaluating strings as script', () => {
  assert.ok(!webviewCsp('vscode-resource:').includes("'unsafe-eval'"));
});

test('the wireframe toggle turns wireframe on, then off again', () => {
  const material = new THREE.MeshStandardMaterial();
  const root = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), material));
  assert.equal(toggleWireframe(root), true);
  assert.equal(material.wireframe, true);
  assert.equal(toggleWireframe(root), false);
  assert.equal(material.wireframe, false);
});

test('DXF z points up in the 3D view', () => {
  const root = buildInline3d([{ positions: [0, 0, 0, 2, 0, 0, 2, 0, 10], indices: [0, 1, 2], color: [1, 0, 0] }]);
  const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  assert.ok(Math.abs(size.y - 10) < 1e-6, `height should be 10, got ${size.y}`);
});

test('a drawing at survey coordinates keeps its small details', () => {
  // VN-2000 in millimetres: float32 alone would round these 1 mm steps away
  const [x, y] = [587_654_321, 1_198_765_432];
  const root = buildInline3d([{ positions: [x, y, 0, x + 1, y, 0, x + 1, y + 2, 3], indices: [0, 1, 2], color: [1, 0, 0] }]);
  const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  assert.deepEqual(size.toArray().map((v) => Math.round(v * 1e3) / 1e3), [1, 3, 2]);
});

test('the STEP engine reads a model where evaluating strings is forbidden, as in the webview', async () => {
  const context = vm.createContext(
    { window: {}, console, TextDecoder, setTimeout, clearTimeout, performance },
    { codeGeneration: { strings: false, wasm: true } }
  );
  const source = read('src', 'webview', 'loaders', 'occt-import-js.browser.js').toString('utf-8');
  const start = vm.runInContext(`(() => { ${source}\n; return occtimportjs; })()`, context);
  const occt = await start({ wasmBinary: read('node_modules', 'occt-import-js', 'dist', 'occt-import-js.wasm') });
  const dir = path.join(repo, 'node_modules', 'occt-import-js', 'test', 'testfiles', 'simple-basic-cube');
  const file = fs.readdirSync(dir).find((name) => /\.(stp|step)$/i.test(name));
  assert.ok(file);
  const result = occt.ReadStepFile(new Uint8Array(fs.readFileSync(path.join(dir, file))), null);
  assert.equal(result.success, true);
  assert.equal(result.meshes.length, 1);
  assert.equal(result.meshes[0].index.array.length, 12 * 3, 'a cube is twelve triangles');
});

test('the downloaded engines are pinned to the bundled npm versions', () => {
  for (const asset of [WEB_IFC_WASM, OCCT_WASM]) {
    const manifest = JSON.parse(read('node_modules', asset.package, 'package.json').toString('utf-8'));
    assert.equal(asset.version, manifest.version);
    checkAsset(asset, read('node_modules', asset.package, asset.packagePath));
  }
});

test('an engine download with other bytes is refused', () => {
  assert.throws(() => checkAsset(OCCT_WASM, Buffer.from('<html>captive portal</html>')), /not the expected file/);
});
