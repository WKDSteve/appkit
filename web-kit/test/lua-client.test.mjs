// The page's side of the engine in a worker: the parts the packer writes, read back the way a page does, and the client
// with the worker of lua-worker.js in this process (real wasmoon, messages copied the way a worker's are). The cases are
// those of tasks-desktop's ui/web/embedded.test.mjs and worker-client.test.mjs.
//
//   node --test test/lua-client.test.mjs        (from web-kit/, after the install of ui-kit)

import assert from 'node:assert/strict';
import { test as base } from 'node:test';
import { gzipSync } from 'node:zlib';
import { base64ByAtob, base64Bytes, loadParts, PART_IDS, startBlobWorker, unpack, WorkerClient } from '../src/lua-client.js';
import { startWorker } from '../src/lua-worker.js';
import { assemble, CSP_WASM_WORKER } from '../src/pack.js';
import { shimModules, vimShim } from '../src/vim-shim.js';
import { DOOR, factory } from './vm.mjs';

// An answer that never comes (a wrong id, a lost message) must fail the test, not hang the run.
const test = (name, fn) => base(name, { timeout: 120_000 }, fn);

const pack = (data) => gzipSync(Buffer.from(data)).toString('base64').replace(/.{1,76}/g, '$&\n');
const bundleText = JSON.stringify({ engine: { commit: 'a'.repeat(40), lib_commit: 'b'.repeat(40) }, modules: { x: 'return 1' } });

test('gzip and base64 come back as the bytes, also with line breaks and multi-byte text', async () => {
  const bytes = await unpack(pack('héllo ☃ wörld'));
  assert.equal(new TextDecoder().decode(bytes), 'héllo ☃ wörld');
  assert.equal((await unpack(pack(new Uint8Array([0, 1, 2, 255])))).join(','), '0,1,2,255');
  await assert.rejects(unpack('not gzip at all'), /./);
});

test('Uint8Array.fromBase64 and the way over atob give the same bytes, line breaks and all', (t) => {
  // Chrome has it since 140; a Node whose V8 lacks it (no version is pinned) compares the way over atob alone.
  const native = typeof Uint8Array.fromBase64 === 'function' ? Uint8Array.fromBase64 : null;
  if (!native) t.diagnostic('this Node has no Uint8Array.fromBase64: only the way over atob is compared');
  let seed = 7;
  const random = (n) => Uint8Array.from({ length: n }, () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24);
  for (const n of [0, 1, 2, 3, 4, 119, 120, 121, 4096, 300_001]) {
    const bytes = random(n);
    // As the packer writes a part (lines of 120) and as other tools do (76, CRLF).
    for (const text of [
      Buffer.from(bytes).toString('base64'),
      Buffer.from(bytes).toString('base64').replace(/.{1,120}/g, '$&\n'),
      Buffer.from(bytes).toString('base64').replace(/.{1,76}/g, '$&\r\n'),
    ]) {
      if (native) {
        const fast = base64Bytes(text, native);
        assert.ok(fast instanceof Uint8Array);
        assert.deepEqual(fast, bytes, `fast, ${n} bytes`);
      }
      const slow = base64Bytes(text, null);
      assert.ok(slow instanceof Uint8Array);
      assert.deepEqual(slow, bytes, `fallback, ${n} bytes`);
      assert.deepEqual(base64ByAtob(text), bytes);
      assert.deepEqual(base64Bytes(text), bytes, 'the default gives the same bytes');
    }
  }
  for (const bad of ['a', 'ab!c', '@@@@']) {
    if (native) assert.throws(() => base64Bytes(bad, native), `fast refuses ${bad}`);
    assert.throws(() => base64Bytes(bad, null), `fallback refuses ${bad}`);
  }
});

/**
 * The module loaded anew with `Uint8Array.fromBase64` set to `value` (undefined: as a browser without it), so its
 * default is looked up again; `fromBase64` is put back afterwards.
 */
async function freshWith(value) {
  const real = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64');
  if (value === undefined) delete Uint8Array.fromBase64;
  else Object.defineProperty(Uint8Array, 'fromBase64', { value, writable: true, configurable: true });
  try {
    return await import(`../src/lua-client.js?fromBase64=${value === undefined ? 'none' : 'spy'}`);
  } finally {
    if (real) Object.defineProperty(Uint8Array, 'fromBase64', real);
    else delete Uint8Array.fromBase64;
  }
}

test('by default the bytes come from Uint8Array.fromBase64 where the browser has it, and over atob where it has none', async () => {
  const used = [];
  const spy = (text) => {
    used.push(text);
    return new Uint8Array([42]);
  };
  const withIt = await freshWith(spy);
  assert.deepEqual([...withIt.base64Bytes('AAEC')], [42], 'the default is the browser\'s fromBase64');
  assert.deepEqual(used, ['AAEC']);
  const without = await freshWith(undefined);
  assert.deepEqual([...without.base64Bytes('AAEC')], [0, 1, 2], 'without it the default is the way over atob');
  assert.deepEqual(used, ['AAEC']);
});

test('the fast path is taken where there is one, and the fallback where there is none', () => {
  const used = [];
  const fake = (text) => {
    used.push(text);
    return new Uint8Array([42]);
  };
  assert.deepEqual([...base64Bytes('AAEC', fake)], [42]);
  assert.deepEqual(used, ['AAEC']);
  assert.deepEqual([...base64Bytes('AAEC', null)], [0, 1, 2]);
});

test('unpacking puts the bytes into no Blob (one copy less, and in Chrome no reading back from its blob store)', async () => {
  const real = globalThis.Blob;
  globalThis.Blob = class {
    constructor() {
      throw new Error('a Blob was made');
    }
  };
  try {
    assert.equal(new TextDecoder().decode(await unpack(pack('no blob'))), 'no blob');
  } finally {
    globalThis.Blob = real;
  }
});

test('a page made by the packer gives its parts back', async () => {
  const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const html = assemble({
    css: '',
    js: '',
    partIds: [...PART_IDS],
    parts: { worker: Buffer.from('self.x = 1'), wasm, bundle: Buffer.from(bundleText), shim: Buffer.from('-- shim') },
    csp: CSP_WASM_WORKER,
    title: 'demo',
    comment: 'test',
  });
  const read = (id) => html.match(new RegExp(`<script id="${id}" type="application/octet-stream">([^<]*)</script>`))?.[1] ?? null;
  const parts = await loadParts(read);
  assert.equal(parts.worker, 'self.x = 1');
  assert.deepEqual([...new Uint8Array(parts.wasm)], [...wasm]);
  assert.equal(parts.bundle.engine.commit, 'a'.repeat(40));
  assert.deepEqual(parts.bundle.modules, { x: 'return 1' });
  assert.equal(parts.shim, '-- shim');
});

test('a part that is missing or empty is named, and a bundle that is none is refused', async () => {
  const good = { worker: pack('w'), wasm: pack('x'), bundle: pack(bundleText), shim: pack('s') };
  for (const id of PART_IDS) {
    await assert.rejects(loadParts((x) => (x === id ? null : good[x])), new RegExp(`part "${id}"`), `${id} missing`);
    await assert.rejects(loadParts((x) => (x === id ? '  \n ' : good[x])), new RegExp(`part "${id}"`), `${id} empty`);
  }
  for (const bad of ['[]', '{"modules":{}}', '{"engine":{"commit":3},"modules":{}}', '"text"', 'null', '{"engine":{"commit":"c"},"modules":null}', '{"engine":{"commit":"c"}}']) {
    await assert.rejects(loadParts((x) => (x === 'bundle' ? pack(bad) : good[x])), /not an engine bundle/, bad);
  }
  await assert.rejects(loadParts((x) => (x === 'bundle' ? pack('{not json') : good[x])), SyntaxError);
});

test('the worker is classic, from a blob, and its address is kept for the browser to fetch', () => {
  const made = [];
  const host = {
    Blob: class {
      constructor(parts, options) {
        made.push(['blob', parts.join(''), options.type]);
      }
    },
    URL: { createObjectURL: () => 'blob:null/1', revokeObjectURL: () => made.push(['revoke']) },
    Worker: class {
      constructor(url, options) {
        made.push(['worker', url, options.type]);
      }
    },
  };
  const worker = startBlobWorker('self.postMessage(1)', host);
  assert.ok(worker);
  assert.deepEqual(made, [
    ['blob', 'self.postMessage(1)', 'text/javascript'],
    ['worker', 'blob:null/1', 'classic'],
  ]);
});

test('under Trusted Types the app makes the address of the worker', () => {
  const made = [];
  const value = { toString: () => 'blob:null/2' };
  const host = { Blob, URL: { createObjectURL: () => assert.fail('the app makes the address') }, Worker: class { constructor(url) { made.push(url); } } };
  startBlobWorker('1', host, (blob, urls) => (made.push(blob instanceof Blob, urls === host.URL), value));
  assert.deepEqual(made, [true, true, value], 'the value goes to the worker as it is, not as a string');
});

// -- the client and the worker --------------------------------------------------------------------------------------------

/** A small engine over the folder it is asked for: `list`, `read`, `write`, `rename`, `upload`. */
const ENGINE = `
local M = {}
local function slurp(path)
  local f = assert(io.open(path, "rb"))
  local text = f:read("*a")
  f:close()
  return text
end
local function spit(path, text)
  local f = assert(io.open(path, "wb"))
  f:write(text)
  f:close()
end
function M.call(method, request, opts)
  local r = request and vim.json.decode(request) or {}
  if method == "list" then
    local names = vim.fn.readdir(opts.root)
    table.sort(names)
    return vim.json.encode({ names = names, home = vim.env.HOME, demo = vim.env.DEMO })
  elseif method == "read" then
    return vim.json.encode({ text = slurp(opts.root .. "/" .. r.path) })
  elseif method == "write" then
    spit(opts.root .. "/" .. r.path, r.text)
    return "{}"
  elseif method == "remove" then
    os.remove(opts.root .. "/" .. r.path)
    return "{}"
  elseif method == "echo" then
    vim.notify("echo", 2)
    return vim.json.encode({ n = r.n })
  end
  return vim.json.encode({ kind = "demo.error" }), "unknown_method"
end
return M
`;
const ROOT = '/folder';
const enc = (text) => new TextEncoder().encode(text);
const FILES = () => new Map([['a.md', enc('a')], ['b.md', enc('b')], ['sub/c.md', enc('c')]]);
const NOTHING = { added: [], modified: [], removed: [], removedDirs: [] };
const INIT = (more) => ({
  wasm: new ArrayBuffer(0),
  bundle: { engine: { commit: 'a'.repeat(40) }, modules: { ...shimModules(), 'demo.api': ENGINE } },
  shim: vimShim(),
  door: DOOR,
  ...more,
});

/** A worker in this process: a port for the client and a scope for `startWorker`, every message copied. */
function pair() {
  const port = { onmessage: null, postMessage: (m) => { const data = structuredClone(m); queueMicrotask(() => scope.onmessage({ data })); } };
  const scope = {
    fetch: async () => new Response(''),
    onmessage: null,
    postMessage: (m) => { const data = structuredClone(m); queueMicrotask(() => port.onmessage?.({ data })); },
  };
  startWorker(scope, { factory: () => factory() });
  return port;
}

async function opened(more, files = FILES()) {
  const client = new WorkerClient(pair());
  await client.init(INIT(more));
  await client.mount(ROOT, files);
  return client;
}
const ask = async (client, method, request = {}) => JSON.parse((await client.call(method, JSON.stringify(request), { root: ROOT })).text);

test('the engine answers over the mounted folder, with the environment and the log of the page', async () => {
  const client = await opened({ env: { DEMO: 'yes' } });
  const logs = [];
  client.onLog = (level, message) => logs.push([level, message]);
  assert.deepEqual(await ask(client, 'list'), { names: ['a.md', 'b.md', 'sub'], home: '/home/web', demo: 'yes' });
  assert.deepEqual(await ask(client, 'read', { path: 'sub/c.md' }), { text: 'c' });
  assert.deepEqual(await client.call('nope', null, { root: ROOT }), { text: '{"kind":"demo.error"}', code: 'unknown_method' }, 'a refusal is a result');
  const n = await Promise.all([1, 2, 3, 4, 5].map((i) => ask(client, 'echo', { n: i })));
  assert.deepEqual(n.map((r) => r.n), [1, 2, 3, 4, 5], 'answers find their own question');
  assert.deepEqual(logs[0], [2, 'echo']);
  await assert.rejects(client.init(INIT()), /already started/);
  assert.equal((await ask(client, 'echo', { n: 6 })).n, 6, 'the first engine keeps answering');
});

test('pending lists what the engine changed with the bytes to write, and accept takes over just what was written', async () => {
  const client = await opened();
  assert.deepEqual(await client.changes(), NOTHING);
  await ask(client, 'write', { path: 'a.md', text: 'a2' });
  await ask(client, 'write', { path: 'n.md', text: 'new' });
  await ask(client, 'remove', { path: 'b.md' });
  const { changes, files } = await client.pendingFiles();
  assert.deepEqual(changes, { added: ['n.md'], modified: ['a.md'], removed: ['b.md'], removedDirs: [] });
  assert.deepEqual([...files].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]), [['n.md', 'new'], ['a.md', 'a2']]);
  await client.accept({ ...NOTHING, added: ['n.md'], removed: ['b.md'] });
  assert.deepEqual(await client.changes(), { ...NOTHING, modified: ['a.md'] });
  await client.accept(changes);
  assert.deepEqual(await client.changes(), NOTHING);
  for (const bad of ['../x.md', 'a/../b.md', '/abs.md']) await assert.rejects(client.accept({ ...NOTHING, added: [bad] }), /not a plain path/, bad);
});

test('a second mount replaces the folder, also at another root; a refused one leaves it as it is', async () => {
  const client = await opened();
  for (const bad of ['../outside.md', 'a/../b.md', '/abs.md', 'a//b.md', 'a\\b.md', '__proto__', '']) {
    await assert.rejects(client.mount(ROOT, new Map([[bad, enc('x')]])), /not a plain path/, JSON.stringify(bad));
    await assert.rejects(client.mount('/other', new Map([['ok.md', enc('x')], [bad, enc('x')]])), /not a plain path/, JSON.stringify(bad));
  }
  for (const root of ['folder', '/', '/a/../b']) await assert.rejects(client.mount(root, new Map()), /absolute folder/);
  assert.equal((await ask(client, 'list')).names.length, 3);
  assert.deepEqual(await client.changes(), NOTHING, 'and it is still the mounted one');
  assert.equal(await client.mount(ROOT, { 'z.md': enc('z') }), 1);
  assert.deepEqual((await ask(client, 'list')).names, ['z.md']);
  await client.mount('/other', FILES());
  assert.deepEqual((await ask(client, 'list')).names, [], 'two folders never lie side by side');
});

test('after a mount that stops half way there is no folder, not one whose files read as removed', async () => {
  const client = await opened();
  // a name that is a file and a folder: the VM refuses the second
  await assert.rejects(client.mount(ROOT, new Map([['x', enc('file')], ['x/y.md', enc('in it')]])));
  await assert.rejects(client.changes(), /no folder is mounted/);
  await assert.rejects(client.pendingFiles(), /no folder is mounted/);
  await client.mount(ROOT, FILES());
  assert.deepEqual(await client.changes(), NOTHING);
});

test('files of the page lie in the upload folder and nowhere else, and go again', async () => {
  const client = await opened({ uploadDir: '/home/web/upload' });
  const there = async () => JSON.parse((await client.call('list', null, { root: '/home/web/upload' })).text).names;
  await client.stage(new Map([['a.png', enc('png')], ['b.png', enc('png')]]));
  assert.deepEqual(await there(), ['a.png', 'b.png']);
  assert.deepEqual(await client.changes(), NOTHING, 'no file of the folder');
  for (const bad of ['../a.md', 'x/y', '..', '']) {
    await assert.rejects(client.stage({ [bad]: enc('x') }), /not a plain file name/, bad);
    await assert.rejects(client.unstage([bad]), /not a plain file name/, bad);
  }
  await client.unstage(['a.png', 'b.png', 'never.png']);
  assert.deepEqual(await there(), []);
  await assert.rejects((await opened()).stage({ 'a.png': enc('x') }), /takes no files/);
});

test('before init and before a mount every question is refused by name, an unknown message too', async () => {
  const early = new WorkerClient(pair());
  await assert.rejects(early.call('list', null), /not started/);
  await assert.rejects(early.mount(ROOT, new Map()), /not started/);
  await early.init(INIT());
  await assert.rejects(early.changes(), /no folder is mounted/);
  await assert.rejects(early.accept(NOTHING), /no folder is mounted/);
  const port = pair();
  for (const type of ['nope', 'constructor', undefined]) {
    const reply = new Promise((ok) => (port.onmessage = (event) => ok(event.data)));
    port.postMessage({ type, id: 7 });
    assert.match((await reply).message, /knows no message/);
  }
});

test('an engine that does not start rejects init with the reason', async () => {
  const client = new WorkerClient(pair());
  await assert.rejects(client.init(INIT({ shim: 'this is no Lua' })), /./);
  await assert.rejects(client.call('list', null), /./);
});

test('init moves the WASM to the worker instead of copying it, once at a time', async () => {
  const sent = [];
  const port = { onmessage: null, postMessage: (message, transfer) => sent.push([message, transfer]) };
  const client = new WorkerClient(port);
  const options = INIT();
  const starting = client.init(options);
  await assert.rejects(client.init(INIT()), /already starting/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0].type, 'init');
  assert.deepEqual(sent[0][1], [options.wasm], 'the buffer is in the transfer list');
  port.onmessage({ data: { type: 'ready', ms: 1 } });
  assert.equal(await starting, 1);
});

test('what waits is rejected when the client is closed, when the worker fails, and when a message cannot be sent', async () => {
  const port = { onmessage: null, postMessage() {} };
  const client = new WorkerClient(port);
  const waiting = [client.init(INIT()), client.call('list', null)];
  port.onerror({ message: 'SyntaxError: x' });
  for (const w of waiting) await assert.rejects(w, /the worker failed: SyntaxError: x/);
  port.postMessage = () => { throw new Error('DataCloneError'); };
  await assert.rejects(client.call('list', null), /DataCloneError/);
  for (let i = 0; i < 2; i++) await assert.rejects(client.init(INIT()), /DataCloneError/, 'a start that was not sent is no start');
  port.postMessage = () => {};
  const last = client.changes();
  client.close();
  await assert.rejects(last, /closed/);
  await assert.rejects(client.call('list', null), /closed/);
  await assert.rejects(client.init(INIT()), /closed/);
  assert.equal(port.onmessage, null);
});
