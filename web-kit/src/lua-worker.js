// The worker of a web variant: the engine (lua-vm.js) runs here, off the page's thread, over the folder the page mounts.
// The page's side is lua-client.js; worker-source.js makes the one script of it that the page carries.
//
// A classic worker started from a blob, never `type: module`: a module worker from a blob does not start on a page
// opened from disk (`file://`), a classic one does. The page hands in everything at `init`: the WASM of the VM, the Lua
// sources and the vim shim, so the worker never loads a file and never asks the network.
//
// The VM's loader asks `fetch` for its WASM. For the one address WASM_URL this worker answers from the bytes it got;
// every other request goes to the real `fetch`, which the page's CSP (`connect-src 'none'`) refuses.

import { filesRecord, FolderMount, safeName } from './folder-files.js';
import { EngineVm } from './lua-vm.js';

export const WASM_URL = 'embedded:glue.wasm';

/** Let `fetch(WASM_URL)` answer with `bytes`, without a request. */
export function serveEmbeddedWasm(scope, bytes) {
  const real = scope.fetch.bind(scope);
  scope.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === WASM_URL) {
      return Promise.resolve(new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } }));
    }
    return real(input, init);
  };
}

/** Plain segments only, so that a name from a folder never leaves the folder of the VM it belongs to. */
function checkPaths(paths) {
  const bad = paths.find((path) => !path.split('/').every(safeName));
  if (bad !== undefined) throw new Error(`not a plain path inside the folder: ${JSON.stringify(bad)}`);
}

/**
 * Answer the messages of `scope` (the worker's `self`). `factory(url)` makes the VM's factory, which loads its WASM from
 * `url`: `(url) => new LuaFactory(url)` of wasmoon.
 */
export function startWorker(scope, { factory }) {
  let engine = null;
  let folder = null;
  let uploadDir = null;

  async function start(msg) {
    // One engine per worker: a second init would wrap `fetch` again and start a second VM beside the first.
    if (engine) throw new Error('the engine is already started (one init per worker)');
    const t0 = performance.now();
    serveEmbeddedWasm(scope, msg.wasm);
    uploadDir = msg.uploadDir ?? null;
    engine = EngineVm.create({
      factory: factory(WASM_URL),
      bundle: msg.bundle,
      shim: msg.shim,
      door: msg.door,
      env: msg.env,
      log: (level, message) => scope.postMessage({ type: 'log', level, message }),
    });
    await engine;
    return { type: 'ready', ms: Math.round(performance.now() - t0) };
  }

  const mounted = () => {
    if (!folder) throw new Error('no folder is mounted');
    return folder;
  };

  const answers = {
    mount(vm, { root, files }) {
      const t0 = performance.now();
      // Refused before the folder that is there is touched: a bad path, a bad root.
      checkPaths(Object.keys(files));
      const next = new FolderMount(vm.fs, root);
      // From here on there is no folder until the new one is whole. A mount that stops half way leaves an error behind
      // every later question, never a change list in which the files that did not get in read as removed.
      const before = folder;
      folder = null;
      // The folder of the old root goes too: two folders never lie in the VM side by side.
      if (before && before.root !== root) before.load(new Map());
      next.load(new Map(Object.entries(files)));
      folder = next;
      return { type: 'mounted', files: Object.keys(files).length, ms: Math.round(performance.now() - t0) };
    },
    changes: () => ({ type: 'changes', changes: mounted().changes() }),
    pending() {
      const at = mounted();
      const changes = at.changes();
      const files = filesRecord(
        [...changes.added, ...changes.modified].map((rel) => {
          const bytes = at.read(rel);
          if (!bytes) throw new Error(`a changed file is gone from the VM: ${JSON.stringify(rel)}`);
          return [rel, bytes];
        }),
      );
      return { type: 'pending', changes, files };
    },
    accept(_, { changes }) {
      const at = mounted();
      checkPaths([...changes.added, ...changes.modified, ...changes.removed]);
      at.accept(changes);
      return { type: 'accepted' };
    },
    call(vm, { method, request, options }) {
      const t0 = performance.now();
      const { text, code } = vm.call(method, request, options);
      return { type: 'result', text, code, ms: Math.round(performance.now() - t0) };
    },
    stage(vm, { files }) {
      staged(Object.keys(files));
      vm.mount(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [`${uploadDir}/${name}`, bytes])));
      return { type: 'staged' };
    },
    unstage(vm, { names }) {
      staged(names);
      for (const name of names) {
        try {
          vm.fs.unlink(`${uploadDir}/${name}`);
        } catch {
          // gone already
        }
      }
      return { type: 'staged' };
    },
  };

  /** One plain name each: nothing the page sends lands anywhere but in the upload folder. */
  function staged(names) {
    if (!uploadDir) throw new Error('this engine takes no files (init without uploadDir)');
    const bad = names.find((name) => !safeName(name));
    if (bad !== undefined) throw new Error(`not a plain file name: ${JSON.stringify(bad)}`);
  }

  scope.onmessage = async ({ data: msg }) => {
    try {
      if (msg.type === 'init') {
        scope.postMessage(await start(msg));
        return;
      }
      if (!Object.hasOwn(answers, msg.type)) throw new Error(`the worker knows no message ${JSON.stringify(msg.type)}`);
      if (!engine) throw new Error('the engine is not started (init first)');
      const reply = answers[msg.type](await engine, msg);
      scope.postMessage({ ...reply, id: msg.id });
    } catch (err) {
      scope.postMessage({ type: 'error', id: msg.id, message: String(err) });
    }
  };
}
