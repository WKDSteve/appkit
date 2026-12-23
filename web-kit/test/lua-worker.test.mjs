// The script of the worker as an app's page carries it: made by worker-source.js from wasmoon and the kit's modules, run as
// a classic script in a context of its own (no import, no Node), with the WASM the page hands in.
//
//   node --test test/lua-worker.test.mjs        (from web-kit/, after the install of ui-kit)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { serveEmbeddedWasm, WASM_URL } from '../src/lua-worker.js';
import { shimModules, vimShim } from '../src/vim-shim.js';
import { classic, WORKER_MODULES, workerSource } from '../src/worker-source.js';
import { DOOR, ENGINE, wasmoonFile } from './vm.mjs';

const loader = () => readFileSync(wasmoonFile('index.js'), 'utf8');

test('the one script starts the engine from the WASM it was handed, and asks the network for nothing', { timeout: 120_000 }, async () => {
  const requests = [];
  const replies = [];
  let told;
  const self = {
    fetch: async (url) => {
      requests.push(String(url));
      throw new Error('refused');
    },
    postMessage(reply) {
      replies.push(reply);
      told?.(reply);
    },
    location: { href: 'blob:null/1' },
    WorkerGlobalScope: class {},
    importScripts() {},
    performance, queueMicrotask, setTimeout, clearTimeout, TextDecoder, TextEncoder, URL, Response, crypto, Intl, console,
  };
  self.self = self;
  vm.runInContext(workerSource({ loader: loader() }), vm.createContext(self), { filename: 'worker.js' });
  const ask = (data) => new Promise((ok) => ((told = (r) => r.type !== 'log' && ok(r)), self.onmessage({ data })));
  const wasm = new Uint8Array(readFileSync(wasmoonFile('glue.wasm'))).buffer;
  const bundle = { engine: { commit: 'a'.repeat(40) }, modules: { ...shimModules(), 'demo.api': ENGINE } };
  assert.equal((await ask({ type: 'init', wasm, bundle, shim: vimShim(), door: DOOR })).type, 'ready', JSON.stringify(replies));
  assert.equal((await ask({ type: 'mount', id: 1, root: '/f', files: { 'a.md': new TextEncoder().encode('a') } })).files, 1);
  const answer = await ask({ type: 'call', id: 2, method: 'echo', request: '{"a":1}', options: { root: '/f' } });
  assert.deepEqual(JSON.parse(answer.text), { opts: { root: '/f' }, request: { a: 1 } });
  assert.deepEqual(requests, []);
});

test('only the one address is answered from the bytes', async () => {
  const asked = [];
  const scope = { fetch: async (input) => (asked.push(String(input.url ?? input)), new Response('net')) };
  serveEmbeddedWasm(scope, new Uint8Array([1, 2]).buffer);
  for (const input of [WASM_URL, new URL(WASM_URL)]) {
    const answer = await scope.fetch(input);
    assert.equal(answer.headers.get('content-type'), 'application/wasm');
    assert.deepEqual([...new Uint8Array(await answer.arrayBuffer())], [1, 2]);
  }
  for (const other of ['https://example.org/glue.wasm', `${WASM_URL}x`]) assert.equal(await (await scope.fetch(other)).text(), 'net');
  assert.equal(asked.length, 2);
});

test('a module becomes a part of a classic script, and what cannot is refused', () => {
  const js = "import { a,\n  b } from './x.js';\nimport './y.js';\nexport const c = 1;\nexport function d() {}\nexport async function e() {}\nexport class F {}\nconst g = 'import x';\nexport { g };\n";
  const out = classic(js);
  assert.doesNotMatch(out, /^\s*(?:import|export)\b/m);
  assert.deepEqual(new Function(`${out}; return [c, typeof d, typeof e, typeof F, g]`)(), [1, 'function', 'function', 'function', 'import x']);
  for (const bad of ["export * from './x.js';", "export { a } from './x.js';", 'export default 1;', "import { a as b } from './x.js';", "import * as x from './x.js';"]) {
    assert.throws(() => classic(bad), /classic:/, bad);
  }
});

test('the parts of the script share one scope: no name is declared twice, every import is one of its modules', () => {
  const src = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  for (const [i, file] of WORKER_MODULES.entries()) {
    for (const [, from] of src(file).matchAll(/^import [^'"]*['"]\.\/([^'"]+)['"]/gm)) {
      assert.ok(WORKER_MODULES.slice(0, i).includes(from), `${file} needs ${from} before it`);
    }
  }
  assert.doesNotThrow(() => new vm.Script(WORKER_MODULES.map((file) => classic(src(file))).join('\n;\n')));
  assert.throws(() => workerSource({ loader: '' }), TypeError);
  assert.throws(() => workerSource({}), TypeError);
});
