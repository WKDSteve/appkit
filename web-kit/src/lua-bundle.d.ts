// The types of lua-bundle.js (plain JavaScript, so that Node runs it from node_modules). Node only: it starts git.

export interface LuaToken {
  type: 'name' | 'string' | 'symbol';
  /** The name, the symbol, or the value of the string (escapes resolved to the escaped character). */
  value: string;
  /** Where the token starts in the source. */
  at: number;
}

/** One module of a bundle, as `luaBundle` saw it. */
export interface LuaModuleReport {
  mod: string;
  /** The size of the source, and without its comments. */
  bytes: number;
  stripped: number;
  /** The literal requires it follows, and the starts of those made at run time (`x...`), which it cannot. */
  requires: string[];
  dynamic: string[];
  /** The `vim.*` names the code uses (`fn.fnamemodify`, `json`, ...), sorted: what the app's vim shim must answer. */
  vim: string[];
}

export interface LuaBundleOptions {
  /** Module name -> source, the first that has a module gives it (`luaFiles` of the engine, then of lib.nvim). */
  sources: readonly Map<string, string>[];
  /** The modules the app calls. */
  entries: readonly string[];
  /** Trees bundled whole (`docmap.core`: every module under it), for requires by a name made at run time. */
  whole?: readonly string[];
  /** Modules never bundled, though required. */
  leftOut?: readonly string[];
  /** Also bundle the modules directly inside the folder of each module bundled (`childrenOf`). */
  children?: boolean;
  /** Drop the comments (the newlines stay); true by default. */
  strip?: boolean;
}

export interface LuaBundle {
  modules: Record<string, string>;
  report: LuaModuleReport[];
  /** Required, but in no source (a built-in of Neovim, an optional module), sorted. */
  missing: string[];
}

export function parseLock(text: string, options?: { commits?: readonly string[]; name?: string }): Record<string, string>;
export function checkout(envName: string, name: string, env?: Record<string, string | undefined>): string;
export function gitFiles(dir: string, commit: string, prefixes: readonly string[]): Map<string, Uint8Array>;
export function luaFiles(dir: string, commit: string, prefixes?: readonly string[]): Map<string, string>;
export function lex(source: string): { tokens: LuaToken[]; comments: [number, number][] };
export function requiresOf(tokens: readonly { type: string; value: string }[]): { literal: string[]; dynamic: string[] };
export function stripComments(source: string, comments: readonly (readonly [number, number])[]): string;
export function childrenOf(files: Map<string, string>, mod: string): string[];
export function luaBundle(options: LuaBundleOptions): LuaBundle;
export function bundleJson(bundle: { engine: Record<string, unknown>; modules: Record<string, string> }): string;
