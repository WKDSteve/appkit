// The types of vim-shim.js: the Lua side of an engine in the page, read by Node at build time.

/** The Lua text that makes the global `vim` of the VM (the `shim` of `EngineVm.create`). */
export function vimShim(): string;

/** What an engine has in Neovim without a file of its own (`vim.inspect`, LuaJIT's `bit`): name -> Lua source. */
export function shimModules(): Record<string, string>;

export interface ShimNotice {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly copyright: string;
  readonly url: string;
}

/** The licences of what `shimModules` carries, for the third-party notices of a page. */
export const SHIM_NOTICES: readonly ShimNotice[];
