// The script of the engine's worker as one classic script (Node, at build time): the VM loader, then the modules of the
// kit it needs with their imports dropped, then the start. A page opened from disk starts no module worker, and a
// classic one cannot import.

import { readFileSync } from 'node:fs';

/**
 * A module as a part of a classic script: imports dropped (also those over several lines), `export` removed. Refuses
 * what it cannot turn into one. Imports and exports are taken by the start of a line, as the modules are written.
 */
export function classic(js) {
  if (/^\s*export\s*\*/m.test(js) || /^\s*export\s*\{[^}]*\}\s*from\b/m.test(js)) {
    throw new Error('classic: a re-export (export ... from) is left');
  }
  if (/^\s*export\s+default\b/m.test(js)) throw new Error('classic: a default export has no name to call it by');
  // A renamed import would leave the script with a name nobody declares.
  if (/^\s*import\b[^'"]*(?:\bas\b)/m.test(js)) throw new Error('classic: an import under another name');
  const out = js
    .replace(/^[ \t]*import\b[^'"]*(['"])[^'"\n]+\1[ \t]*;?/gm, '')
    .replace(/^[ \t]*export\s*\{[^}]*\}[ \t]*;?/gm, '')
    .replace(/^([ \t]*)export\s+/gm, '$1');
  if (/^\s*(?:import|export)\b/m.test(out)) throw new Error('classic: an import or export is left');
  return out;
}

/** The modules of the worker; a module comes after those it uses. */
export const WORKER_MODULES = Object.freeze(['lua-vm.js', 'folder-files.js', 'lua-worker.js']);

/**
 * The worker's script. `loader` is the text of wasmoon's `dist/index.js`, a UMD bundle that sets `self.wasmoon` in a
 * classic worker: the app brings it, with its licence.
 */
export function workerSource({ loader }) {
  if (typeof loader !== 'string' || !loader.includes('LuaFactory')) {
    throw new TypeError('the worker needs the text of wasmoon (dist/index.js) as its loader');
  }
  return [
    loader,
    'const { LuaFactory } = self.wasmoon;',
    ...WORKER_MODULES.map((file) => classic(readFileSync(new URL(file, import.meta.url), 'utf8'))),
    'startWorker(self, { factory: (url) => new LuaFactory(url) });',
  ].join('\n;\n');
}
