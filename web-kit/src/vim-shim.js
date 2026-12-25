// The Lua side of an engine in the page: the vim shim (src/lua/vim-shim.lua) and Neovim's own inspect.lua beside it
// (MIT, its notice is in the file and goes with every copy). Node reads them at build time; the page carries their text
// as one of its parts and hands it to lua-vm.js.

import { readFileSync } from 'node:fs';

const text = (name) => readFileSync(new URL(`./lua/${name}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

/** The Lua text that makes the global `vim` of the VM. */
export function vimShim() {
  return text('vim-shim.lua');
}

/**
 * What an engine has in Neovim without a file of its own: module name -> Lua source. `vim.inspect`, and LuaJIT's `bit`
 * (src/lua/bit.lua, of this kit).
 */
export function shimModules() {
  return { bit: text('bit.lua'), 'vim.inspect': text('inspect.lua') };
}

/** The licence of what `shimModules` carries, for the third-party notices of a page. */
export const SHIM_NOTICES = Object.freeze([
  Object.freeze({
    name: 'inspect.lua (as vim.inspect of Neovim 0.12.2)',
    version: '3.1.0',
    license: 'MIT',
    copyright: 'Copyright (c) 2013 Enrique García Cota',
    url: 'https://github.com/kikito/inspect.lua',
  }),
]);
