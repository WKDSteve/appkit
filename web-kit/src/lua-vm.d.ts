// The types of lua-vm.js: a plugin's engine in a Lua VM in the page.

/** The Lua sources of an engine, as `bundleJson` of lua-bundle.js writes them. */
export interface EngineBundle {
  /** The lock the bundle was made from (`commit`, `lib_commit`, ...). */
  engine: Record<string, string>;
  /** Module name -> Lua source, `vim.inspect` (`shimModules` of vim-shim.js) among them. */
  modules: Record<string, string>;
}

/** The answer of one call: the canonical bytes of one document, and the error code when it is an error. */
export interface CallResult {
  text: string;
  code: string | null;
}

/** Where the engine is asked, and how the error document reads that the shim makes when the engine cannot be loaded. */
export interface EngineDoor {
  /** The module with `call(method, request, options)`: `rules.api`, `tasks_nvim.api`. */
  module: string;
  /** The kind of the error document: `rules.error`. */
  kind: string;
  /** The plugin the document names: `rules.nvim`. */
  plugin: string;
}

/** The part of Emscripten's FS the bridge needs (wasmoon's build exports no `isDir` and no `mkdirTree`). */
export interface MemFs {
  stat(path: string): { mode: number; size: number; mtime: Date };
  readdir(path: string): string[];
  mkdir(path: string): void;
  rmdir(path: string): void;
  unlink(path: string): void;
  writeFile(path: string, data: string | Uint8Array): void;
  readFile(path: string, opts: { encoding: 'utf8' }): string;
  readFile(path: string): Uint8Array;
}

/** What is used of wasmoon's `LuaFactory`; the app brings it, the kit does not depend on wasmoon. */
export interface VmFactory {
  getLuaModule(): Promise<{ module: { FS: unknown } }>;
  createEngine(options: { openStandardLibs: boolean; injectObjects: boolean; enableProxy: boolean }): Promise<{
    global: { get(name: string): unknown; set(name: string, value: unknown): void; close(): void };
    doStringSync(script: string): unknown;
  }>;
}

export interface EngineVmOptions {
  factory: VmFactory;
  bundle: EngineBundle;
  /** The text of the vim shim (`vimShim` of vim-shim.js). */
  shim: string;
  door: EngineDoor;
  /** Environment the engine reads through `vim.env`; `HOME` is `/home/web` when it is not named. */
  env?: Record<string, string>;
  /** Where log lines of the engine go (vim.notify, errors of scheduled callbacks). */
  log?: (level: number, message: string) => void;
  /** The clock in milliseconds; a test fixes it. */
  now?: () => number;
}

export function isDir(mode: number): boolean;
export function isFile(mode: number): boolean;
/** Make the folder `path` of the VM with its parents. Throws when a file is in the way. */
export function mkdirTree(fs: MemFs, path: string): void;
/** Remove the folder `path` of the VM with everything in it. */
export function removeTree(fs: MemFs, path: string): void;

export class EngineVm {
  private constructor();
  static create(options: EngineVmOptions): Promise<EngineVm>;
  readonly fs: MemFs;
  readonly bundle: EngineBundle;
  /** Put files into the VM's file system: path inside the VM -> content. Folders are made as needed. */
  mount(files: Record<string, string | Uint8Array>): void;
  /**
   * One method of the contract. `request` is the JSON of the whole request or null, `options` what the engine's door
   * takes (`{ root, today }`, `{ rulesets, vault }`); a member that is `undefined` or `null` is left out.
   */
  call(method: string, request: string | null, options?: Record<string, unknown>): CallResult;
  close(): void;
}
