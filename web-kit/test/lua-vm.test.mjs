// An engine in the Lua VM: the door, its options and its errors, and the in-memory file system.
//
//   node --test test/lua-vm.test.mjs        (from web-kit/; needs `pnpm -C ../ui-kit install --frozen-lockfile` once)

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { EngineVm, isDir, isFile, mkdirTree, removeTree } from '../src/lua-vm.js';
import { demoVm, DOOR, factory } from './vm.mjs';

test('a call answers the document of the engine; its options arrive, one that is null or undefined does not', async () => {
  const { vm } = await demoVm();
  const r = vm.call('echo', '{"id":"ä/1"}', { rulesets: ['/v/a'], vault: '/v', today: undefined, project: null });
  assert.equal(r.code, null);
  assert.deepEqual(JSON.parse(r.text), { request: { id: 'ä/1' }, opts: { rulesets: ['/v/a'], vault: '/v' } });
  assert.deepEqual(JSON.parse(vm.call('echo', null).text), { opts: {} });
  assert.deepEqual(vm.call('no_such', null), { code: 'unknown_method', text: '{"kind":"demo.error"}' });
  vm.close();
});

test('an engine that throws or cannot be loaded still answers one document, of the kind the app named', async () => {
  const { vm } = await demoVm();
  const raised = vm.call('raise', null);
  const { message, ...rest } = JSON.parse(raised.text);
  assert.equal(raised.code, 'internal');
  assert.deepEqual(rest, { kind: 'demo.error', code: 'internal', plugin: 'demo.nvim', retryable: false, schema: 1 });
  assert.match(message, /broken/);
  vm.close();

  const { vm: bare } = await demoVm({ door: { ...DOOR, module: 'gone.api' } });
  const gone = bare.call('echo', null);
  assert.equal(gone.code, 'internal');
  assert.match(JSON.parse(gone.text).message, /gone\.api/);
  bare.close();
});

test('a door without its three names is refused before a VM is made', async () => {
  for (const door of [undefined, {}, { ...DOOR, module: '' }, { ...DOOR, plugin: undefined }]) {
    const none = { getLuaModule: () => assert.fail('a VM was made') };
    await assert.rejects(EngineVm.create({ factory: none, bundle: { engine: {}, modules: {} }, shim: '', door }), /door\.\w+ is missing/);
  }
});

test('a call does not ask the VM for its door again', async () => {
  const stock = factory();
  let asked = 0;
  const counting = {
    getLuaModule: () => stock.getLuaModule(),
    async createEngine(options) {
      const lua = await stock.createEngine(options);
      const get = lua.global.get.bind(lua.global);
      lua.global.get = (name) => (asked++, get(name));
      return lua;
    },
  };
  const { vm } = await demoVm({ factory: counting });
  for (let i = 0; i < 3; i++) vm.call('echo', null);
  assert.equal(asked, 1);
  vm.close();
});

test('what the engine logs and the environment it reads are the caller’s', async () => {
  const modules = {
    'demo.api': `return { call = function()
      vim.schedule(function() vim.notify("later", vim.log.levels.WARN) end)
      vim.schedule(function() error("in a callback") end)
      return table.concat({ vim.env.HOME, vim.env.GIVEN, tostring(vim.env.PATH), tostring(vim.uv.now()) }, "|")
    end }`,
  };
  const { vm, logs } = await demoVm({ modules, env: { GIVEN: 'yes' }, now: () => 1234 });
  assert.equal(vm.call('x', null).text, '/home/web|yes|nil|1234');
  assert.equal(logs[0], '3 later');
  assert.match(logs[1], /^4 .*in a callback/);
  vm.close();
});

test('files are mounted byte for byte, folders made and removed as trees', async () => {
  const { vm } = await demoVm();
  const bytes = new Uint8Array([0, 255, 13, 10]);
  vm.mount({ '/v/a/b/c.bin': bytes, '/v/a/x.md': 'ä' });
  assert.deepEqual([...vm.fs.readFile('/v/a/b/c.bin')], [...bytes]);
  assert.equal(vm.fs.readFile('/v/a/x.md', { encoding: 'utf8' }), 'ä');
  assert.ok(isDir(vm.fs.stat('/v/a/b').mode) && !isFile(vm.fs.stat('/v/a/b').mode));
  assert.ok(isFile(vm.fs.stat('/v/a/x.md').mode));
  mkdirTree(vm.fs, '/v/a/b');
  assert.throws(() => mkdirTree(vm.fs, '/v/a/x.md/y'), /not a folder: \/v\/a\/x\.md/);
  removeTree(vm.fs, '/v/a');
  assert.throws(() => vm.fs.stat('/v/a'));
  assert.ok(isDir(vm.fs.stat('/v').mode));
  vm.close();
});

test('the VM is a tool of the tests only: no module of the kit imports it and the kit depends on nothing', () => {
  const src = new URL('../src/', import.meta.url);
  for (const file of readdirSync(src).filter((f) => /\.(js|ts)$/.test(f))) {
    assert.doesNotMatch(readFileSync(new URL(file, src), 'utf8'), /(?:from|import|require)\s*\(?\s*['"]wasmoon/, file);
  }
  const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const kit = read('../package.json');
  assert.deepEqual([kit.dependencies, kit.peerDependencies, kit.optionalDependencies], [undefined, undefined, undefined]);
  const ui = read('../../ui-kit/package.json');
  assert.equal(ui.dependencies?.wasmoon ?? ui.peerDependencies?.wasmoon, undefined);
  assert.equal(ui.devDependencies.wasmoon, '1.16.0', 'an exact version');
});
