// wasmoon for the tests of the Lua parts: a devDependency of ui-kit (web-kit installs nothing of its own), so
// `pnpm -C ../ui-kit install --frozen-lockfile` comes first. No module of the kit imports it. Not a test itself.

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { EngineVm } from '../src/lua-vm.js';
import { shimModules, vimShim } from '../src/vim-shim.js';

const uiKit = createRequire(new URL('../../ui-kit/package.json', import.meta.url));
const { LuaFactory } = uiKit('wasmoon');

/** The path of a file of wasmoon's `dist/`, as an app's build reads it. */
export const wasmoonFile = (name) => join(dirname(uiKit.resolve('wasmoon')), name);

export const factory = () => new LuaFactory();

/** A small engine: `echo` answers what it was called with, `raise` throws, any other method is an error document. */
export const ENGINE = `
local M = {}
function M.call(method, request, opts)
  if method == "echo" then
    return vim.json.encode({ request = request and vim.json.decode(request), opts = opts })
  elseif method == "raise" then
    error("broken")
  end
  return vim.json.encode({ kind = "demo.error" }), "unknown_method"
end
return M
`;

export const DOOR = { module: 'demo.api', kind: 'demo.error', plugin: 'demo.nvim' };

/** An EngineVm with the demo engine and `modules`; `logs` collects what it logs. */
export async function demoVm({ modules = {}, ...options } = {}) {
  const logs = [];
  const vm = await EngineVm.create({
    factory: factory(),
    bundle: { engine: { commit: 'a'.repeat(40) }, modules: { ...shimModules(), 'demo.api': ENGINE, ...modules } },
    shim: vimShim(),
    door: DOOR,
    log: (level, message) => logs.push(`${level} ${message}`),
    ...options,
  });
  return { vm, logs };
}

/**
 * The value a Lua text gives when it runs as a module of the engine, so with everything the engine has; an error of it
 * is thrown here. `files` are in the VM's file system.
 */
export async function runLua(code, { files = {}, modules = {}, ...options } = {}) {
  const { vm } = await demoVm({ ...options, modules: { ...modules, 'demo.api': `return { call = function() ${code} end }` } });
  try {
    vm.mount(files);
    const r = vm.call('x', null);
    if (r.code === 'internal') throw new Error(JSON.parse(r.text).message);
    return r.text;
  } finally {
    vm.close();
  }
}
