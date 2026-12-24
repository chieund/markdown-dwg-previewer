import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LazyModel3d, type Model3dViewModule } from '../src/webview/model3dLazy';

/** A 3D view that records its calls, behind a download the test finishes by hand. */
function setup() {
  const calls: string[] = [];
  let format: string | null = null;
  const view = {
    activeModel3dFormat: () => format,
    closeModel3d: () => { format = null; calls.push('close'); },
    showModel3dOpen: (_root: unknown, m: { name: string }) => { format = 'glb'; calls.push(`open ${m.name}`); },
    showModel3dData: (_root: unknown, m: { name: string }) => { format = 'dxf3d'; calls.push(`data ${m.name}`); },
  } as unknown as Model3dViewModule;
  const loads: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const errors: string[] = [];
  const lazy = new LazyModel3d(
    () => new Promise((resolve, reject) => loads.push({ resolve: () => resolve(view), reject })),
    (message) => errors.push(message)
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { lazy, calls, loads, errors, settle };
}
const root = {} as HTMLElement;
const data = (name: string) => ({ type: 'MODEL3D_DATA' as const, name, meshes: [] });
const open = (name: string) => ({ type: 'MODEL3D_OPEN' as const, name, format: 'glb' as const, fileUri: '' });

test('the 3D code is not loaded until a model is shown, and then only once', async () => {
  const { lazy, calls, loads, settle } = setup();
  assert.equal(lazy.activeFormat(), null);
  lazy.close();
  assert.equal(loads.length, 0);
  lazy.showData(root, data('a'));
  loads[0].resolve();
  await settle();
  lazy.showOpen(root, open('b'));
  await settle();
  assert.equal(loads.length, 1);
  assert.deepEqual(calls, ['data a', 'open b']);
});

test('while the 3D code loads, the view already counts as open', () => {
  const { lazy } = setup();
  lazy.showOpen(root, open('a'));
  assert.equal(lazy.activeFormat(), 'glb');
});

test('only the last model asked for is shown', async () => {
  const { lazy, calls, loads, settle } = setup();
  lazy.showData(root, data('a'));
  lazy.showData(root, data('b'));
  loads.forEach((l) => l.resolve());
  await settle();
  assert.deepEqual(calls, ['data b']);
});

test('a model closed before the 3D code arrives never appears', async () => {
  const { lazy, calls, loads, settle } = setup();
  lazy.showData(root, data('a'));
  lazy.close();
  assert.equal(lazy.activeFormat(), null);
  loads[0].resolve();
  await settle();
  assert.deepEqual(calls, []);
});

test('a failed load is reported, and the next attempt loads again', async () => {
  const { lazy, calls, loads, errors, settle } = setup();
  lazy.showData(root, data('a'));
  loads[0].reject(new Error('no script'));
  await settle();
  assert.deepEqual(errors, ['no script']);
  assert.equal(lazy.activeFormat(), null);
  lazy.showData(root, data('b'));
  loads[1].resolve();
  await settle();
  assert.deepEqual(calls, ['data b']);
});
