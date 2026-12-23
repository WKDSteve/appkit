// A plugin's engine in a Lua VM (wasmoon, Lua 5.4) for a web variant: the same documents as `nvim --headless -l
// scripts/<plugin>.lua call <method>`, without Neovim and without a server.
//
// Nothing here knows where it runs or which engine it is. The caller hands in the VM factory (in the browser one whose
// WASM comes from the page itself, in a Node test the stock one; the kit does not depend on wasmoon), the Lua sources
// (lua-bundle.js), the vim shim (vim-shim.js) and the door of the engine, and fills the in-memory file system of the VM
// with the folder. The engine only ever sees that file system: a path is a path inside the VM, never one of the machine.

const HOME = '/home/web';

const S_IFMT = 0o170000;
export const isDir = (mode) => (mode & S_IFMT) === 0o040000;
export const isFile = (mode) => (mode & S_IFMT) === 0o100000;

/** Make the folder `path` of the VM with its parents. */
export function mkdirTree(fs, path) {
  let at = '';
  for (const part of path.split('/').filter(Boolean)) {
    at += `/${part}`;
    try {
      fs.mkdir(at);
    } catch {
      if (!isDir(fs.stat(at).mode)) throw new Error(`not a folder: ${at}`);
    }
  }
}

/** Remove the folder `path` of the VM with everything in it. */
export function removeTree(fs, path) {
  for (const name of fs.readdir(path)) {
    if (name === '.' || name === '..') continue;
    const child = `${path}/${name}`;
    if (isDir(fs.stat(child).mode)) removeTree(fs, child);
    else fs.unlink(child);
  }
  fs.rmdir(path);
}

const DOOR = ['module', 'kind', 'plugin'];

export class EngineVm {
  #lua;
  // Taken once: every `global.get` makes a new JS wrapper with its own reference into the Lua registry.
  #call;

  /** Use `EngineVm.create`. */
  constructor(lua, fs, bundle) {
    this.#lua = lua;
    this.#call = lua.global.get('__web_call');
    this.fs = fs;
    this.bundle = bundle;
  }

  static async create(opts) {
    const door = opts.door ?? {};
    for (const key of DOOR) {
      if (typeof door[key] !== 'string' || door[key] === '') throw new Error(`EngineVm: door.${key} is missing`);
    }
    const wasm = await opts.factory.getLuaModule();
    const fs = wasm.module.FS;
    const lua = await opts.factory.createEngine({ openStandardLibs: true, injectObjects: false, enableProxy: false });
    const env = { HOME, ...(opts.env ?? {}) };
    const log = opts.log ?? (() => {});
    const now = opts.now ?? (() => Date.now());
    const names = Object.keys(opts.bundle.modules).sort().join('\n');
    let segmenter;
    // Every answer to Lua is a string, a boolean or undefined (nil): numbers and tables would depend on how wasmoon
    // converts them (an integer or a float), the shim parses what it needs. Never null: wasmoon looks for a `.then` on
    // every object it gets back, and `typeof null` is 'object'.
    lua.global.set('__web', {
      door: (key) => (DOOR.includes(key) ? door[key] : undefined),
      module_names: () => names,
      source: (name) => opts.bundle.modules[name],
      env: (name) => (Object.hasOwn(env, name) ? env[name] : undefined),
      set_env: (name, value) => {
        if (value === null || value === undefined) delete env[name];
        else env[name] = String(value);
      },
      home: () => HOME,
      now_ms: () => String(now()),
      log: (level, message) => log(Number(level), String(message)),
      // The characters of a text with the marks that belong to them, a JSON array. The locale does not matter here.
      graphemes: (text) => {
        segmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' });
        return JSON.stringify(Array.from(segmenter.segment(text), (s) => s.segment));
      },
      stat: (path) => {
        try {
          const st = fs.stat(path);
          const kind = isDir(st.mode) ? 'directory' : isFile(st.mode) ? 'file' : 'other';
          const ms = st.mtime.getTime();
          return `${kind} ${st.size} ${Math.floor(ms / 1000)} ${(ms % 1000) * 1_000_000} ${st.mode}`;
        } catch {
          return undefined;
        }
      },
      // JSON, not a separated list: a name may hold a tab or a newline on the system the folder comes from.
      readdir: (path) => {
        try {
          return JSON.stringify(
            fs
              .readdir(path)
              .filter((n) => n !== '.' && n !== '..')
              .map((n) => [n, isDir(fs.stat(`${path}/${n}`).mode) ? 'directory' : 'file']),
          );
        } catch {
          return undefined;
        }
      },
      mkdir: (path, parents) => {
        try {
          if (parents) mkdirTree(fs, path);
          else fs.mkdir(path);
          return true;
        } catch {
          return false;
        }
      },
      rmdir: (path, recursive) => {
        try {
          if (recursive) removeTree(fs, path);
          else fs.rmdir(path);
          return true;
        } catch {
          return false;
        }
      },
    });
    lua.doStringSync(opts.shim);
    return new EngineVm(lua, fs, opts.bundle);
  }

  /** Put files into the VM's file system: path inside the VM -> content. Folders are made as needed. */
  mount(files) {
    for (const [path, content] of Object.entries(files)) {
      const dir = path.slice(0, path.lastIndexOf('/'));
      if (dir) mkdirTree(this.fs, dir);
      this.fs.writeFile(path, content);
    }
  }

  /**
   * One method of the contract, as `<plugin> call <method> --params=<json>` would answer it. `request` is the JSON of
   * the whole request or empty, `options` what the engine's door takes as its options (a member that is `undefined` or
   * `null` is left out).
   */
  call(method, request, options = {}) {
    const raw = String(this.#call(method, request ?? '', JSON.stringify(options)));
    const nl = raw.indexOf('\n');
    const code = raw.slice(0, nl);
    return { text: raw.slice(nl + 1), code: code === '' ? null : code };
  }

  close() {
    this.#lua.global.close();
  }
}
