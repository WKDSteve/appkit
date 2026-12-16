// Bundles the Lua sources of an engine for an app's web variant: the modules a Lua VM in the page (wasmoon) loads
// through `package.preload`, as one map module name -> source.
//
// The sources come from the git objects of pinned commits (`gitFiles`, `luaFiles`), never from a working tree, so a
// local change in a checkout cannot slip into the page. Starting at the entry modules, every require with a literal
// name is followed (`require("x")`, `require "x"`, `pcall(require, "x")`); the bundle holds exactly that closure, plus
// whole trees an app names (an engine that requires its backends by a name made at run time). A small Lua lexer finds
// the requires, so a require in a comment or a string is not one, and it drops the comments: the newlines stay, so a
// line number in an error is still the line of the file. Each module comes with a report (its size, the requires that
// are not a literal, the `vim.*` names it uses), which is how an app finds what its vim shim must answer.
//
// What stays with the app: which engine, which entries, the lock file's name and keys, the vim shim and the worker.
// The first two bundles were tasks-desktop's `ui/web/engine-bundle.mjs` (the pilot) and docmap-desktop's
// `web/engine-bundle.mjs`, which copied its lexer and git reading.
//
// Node only (it starts git); plain JavaScript, so that Node runs it from an app's node_modules.

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const FULL_HASH = /^[0-9a-f]{40}$/;

/**
 * The `key = value` lines of a lock file (`#` starts a comment line); the keys named in `commits` must be full commit
 * hashes, or it throws.
 * @param {string} text
 * @param {{ commits?: readonly string[], name?: string }} [options]
 * @returns {Record<string, string>}
 */
export function parseLock(text, { commits = ['commit'], name = 'engine.lock' } = {}) {
  /** @type {Record<string, string>} */
  const lock = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([a-z_]+)\s*=\s*(.*?)\s*$/);
    if (m) lock[m[1]] = m[2];
  }
  const bad = commits.filter((k) => !FULL_HASH.test(lock[k] ?? ''));
  if (bad.length > 0) throw new Error(`${name}: ${bad.join(' and ')} must be full commit hashes`);
  return lock;
}

/**
 * The checkout of a repository: the folder in the variable `envName`, else `REPOS_DIR/<name>`.
 * @param {string} envName
 * @param {string} name
 * @param {Record<string, string | undefined>} [env]
 */
export function checkout(envName, name, env = process.env) {
  if (env[envName]) return env[envName];
  if (env.REPOS_DIR) return join(env.REPOS_DIR, name);
  throw new Error(`${envName} or REPOS_DIR must name the ${name} checkout`);
}

/**
 * The files of one commit under `prefixes`, as a map path -> content (Buffer), read in one `git cat-file --batch`.
 * @param {string} dir
 * @param {string} commit
 * @param {readonly string[]} prefixes
 * @returns {Map<string, Buffer>}
 */
export function gitFiles(dir, commit, prefixes) {
  // -z: without it git quotes a path outside ASCII ("lua/\303\244.lua"), and cat-file would not find it
  const paths = execFileSync('git', ['-C', dir, 'ls-tree', '-r', '-z', '--name-only', commit, '--', ...prefixes], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
  const files = new Map();
  if (paths.length === 0) return files;
  const out = execFileSync('git', ['-C', dir, 'cat-file', '--batch'], {
    input: paths.map((p) => `${commit}:${p}\n`).join(''),
    maxBuffer: 256 * 1024 * 1024,
  });
  let at = 0;
  for (const path of paths) {
    const eol = out.indexOf(0x0a, at);
    const header = out.subarray(at, eol).toString('utf8');
    if (!/^[0-9a-f]+ blob \d+$/.test(header)) throw new Error(`git cat-file: ${header} (${path})`);
    const size = Number(header.split(' ')[2]);
    files.set(path, out.subarray(eol + 1, eol + 1 + size));
    at = eol + 1 + size + 1;
  }
  return files;
}

/**
 * The Lua files of one commit, as a map module name -> source. Under `lua/` the name starts after it; under another
 * folder (`standalone/`) the folder is part of the name. `x.lua` wins over `x/init.lua`, as in the search order of Lua
 * and Neovim (`?.lua` before `?/init.lua`).
 * @param {string} dir
 * @param {string} commit
 * @param {readonly string[]} [prefixes]
 * @returns {Map<string, string>}
 */
export function luaFiles(dir, commit, prefixes = ['lua/']) {
  const files = new Map();
  const fromInit = new Set();
  for (const [path, content] of gitFiles(dir, commit, prefixes)) {
    if (!path.endsWith('.lua')) continue;
    const isInit = path.endsWith('/init.lua');
    const rel = path.startsWith('lua/') ? path.slice('lua/'.length) : path;
    const mod = rel
      .slice(0, -'.lua'.length)
      .replace(/\/init$/, '')
      .replaceAll('/', '.');
    if (files.has(mod) && (isInit || !fromInit.has(mod))) continue;
    files.set(mod, content.toString('utf8'));
    if (isInit) fromInit.add(mod);
    else fromInit.delete(mod);
  }
  return files;
}

/**
 * Lua tokens of `source`: names, strings (with their value), other symbols; comments are skipped but reported as
 * ranges, so they can be cut out. Follows the Lua 5.1-5.4 lexer where it matters for that: long brackets
 * (`[[`, `[==[`), quoted strings with escapes, `--` comments of both kinds.
 * @param {string} source
 */
export function lex(source) {
  /** @type {{ type: 'name' | 'string' | 'symbol', value: string, at: number }[]} */
  const tokens = [];
  /** @type {[number, number][]} */
  const comments = [];
  const n = source.length;
  let i = 0;
  /** `[` `=`* `[` at `at`: the level, or -1 */
  const longBracket = (/** @type {number} */ at) => {
    let j = at + 1;
    while (source[j] === '=') j++;
    return source[j] === '[' ? j - at - 1 : -1;
  };
  const closeLong = (/** @type {number} */ from, /** @type {number} */ level) => {
    const end = source.indexOf(`]${'='.repeat(level)}]`, from);
    if (end < 0) throw new Error(`unfinished long bracket at ${from}`);
    return end + level + 2;
  };
  while (i < n) {
    const c = source[i];
    if (c === '-' && source[i + 1] === '-') {
      const start = i;
      i += 2;
      const level = source[i] === '[' ? longBracket(i) : -1;
      if (level >= 0) i = closeLong(i + level + 2, level);
      else {
        const nl = source.indexOf('\n', i);
        i = nl < 0 ? n : nl;
      }
      comments.push([start, i]);
    } else if (c === '[' && longBracket(i) >= 0) {
      const level = longBracket(i);
      let from = i + level + 2;
      // a newline right after the opening bracket is not part of the string
      if (source[from] === '\r') from++;
      if (source[from] === '\n') from++;
      const end = closeLong(from, level);
      tokens.push({ type: 'string', value: source.slice(from, end - level - 2), at: i });
      i = end;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      let value = '';
      while (j < n && source[j] !== c) {
        if (source[j] === '\\') {
          value += source[j + 1] ?? '';
          j += 2;
        } else if (source[j] === '\n') {
          throw new Error(`unfinished string at ${i}`);
        } else value += source[j++];
      }
      if (j >= n) throw new Error(`unfinished string at ${i}`);
      tokens.push({ type: 'string', value, at: i });
      i = j + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /\w/.test(source[j])) j++;
      tokens.push({ type: 'name', value: source.slice(i, j), at: i });
      i = j;
    } else if (/\s/.test(c)) {
      i++;
    } else {
      tokens.push({ type: 'symbol', value: c, at: i });
      i++;
    }
  }
  return { tokens, comments };
}

/**
 * The requires of a module's tokens: literal names, and the starts of the others (`"x" .. y` is `x...`), which a
 * bundle cannot follow.
 * @param {readonly { type: string, value: string }[]} tokens
 */
export function requiresOf(tokens) {
  /** @type {string[]} */
  const literal = [];
  /** @type {string[]} */
  const dynamic = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'name' || t.value !== 'require') continue;
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    const after = tokens[k + 2];
    if (next?.type === 'string') literal.push(next.value);
    else if (next?.value === '(' && after?.type === 'string' && tokens[k + 3]?.value === ')') literal.push(after.value);
    else if (next?.value === ',' && prev?.value === '(' && tokens[k - 2]?.value === 'pcall') {
      // `pcall(require, "x")`; `pcall(require, "x" .. y)` is a name made at run time
      if (after?.type === 'string' && tokens[k + 3]?.value === ')') literal.push(after.value);
      else dynamic.push(after ? `${after.value}...` : '?');
    } else if (next?.value === '(') dynamic.push(after ? `${after.value}...` : '?');
  }
  return { literal, dynamic };
}

/**
 * `source` without its comments; every newline of a comment stays, so the lines keep their numbers.
 * @param {string} source
 * @param {readonly (readonly [number, number])[]} comments
 */
export function stripComments(source, comments) {
  let out = '';
  let at = 0;
  for (const [start, end] of comments) {
    out += source.slice(at, start) + source.slice(start, end).replace(/[^\n]/g, '');
    at = end;
  }
  return out + source.slice(at);
}

/**
 * The modules directly inside the folder of `mod` (`mod.x`, not `mod.x.y`). lib.nvim's folders are registries: the
 * `init.lua` of a folder requires its siblings by a name made at run time, which no lexer sees, so a bundle that
 * follows `children` brings them along. `@types` (annotations for the language server) is left out.
 * @param {Map<string, string>} files
 * @param {string} mod
 */
export function childrenOf(files, mod) {
  const prefix = `${mod}.`;
  return [...files.keys()].filter((m) => {
    const rest = m.startsWith(prefix) ? m.slice(prefix.length) : '.';
    return !rest.includes('.') && rest !== '@types';
  });
}

const VIM_NAME = /\bvim\.((?:[A-Za-z_]\w*)(?:\.[A-Za-z_]\w*)?)/g;

/**
 * The bundle: the entries, every module of the `whole` trees, and the closure of their literal requires (with
 * `children`, also the modules directly inside the folder of each module bundled). A module is taken from the first of
 * `sources` that has it; a require no source has is `missing` (a built-in of Neovim, an optional module), and a module
 * in `leftOut` is never bundled.
 * @param {{ sources: readonly Map<string, string>[], entries: readonly string[], whole?: readonly string[],
 *   leftOut?: readonly string[], children?: boolean, strip?: boolean }} options
 */
export function luaBundle({ sources, entries, whole = [], leftOut = [], children = false, strip = true }) {
  const skip = new Set(leftOut);
  /** @type {Record<string, string>} */
  const modules = {};
  /** @type {{ mod: string, bytes: number, stripped: number, requires: string[], dynamic: string[], vim: string[] }[]} */
  const report = [];
  const missing = new Set();
  const trees = new Set();
  for (const src of sources) {
    for (const m of src.keys()) {
      if (!m.includes('@types') && whole.some((w) => m === w || m.startsWith(`${w}.`))) trees.add(m);
    }
  }
  const queue = [...entries, ...[...trees].sort()];
  while (queue.length > 0) {
    const mod = /** @type {string} */ (queue.shift());
    if (Object.hasOwn(modules, mod) || skip.has(mod)) continue;
    const src = sources.find((s) => s.has(mod));
    if (!src) {
      missing.add(mod);
      continue;
    }
    const text = /** @type {string} */ (src.get(mod));
    const { tokens, comments } = lex(text);
    const code = stripComments(text, comments);
    modules[mod] = strip ? code : text;
    const { literal, dynamic } = requiresOf(tokens);
    const vim = [...new Set([...code.matchAll(VIM_NAME)].map((m) => m[1]))].sort();
    report.push({ mod, bytes: text.length, stripped: code.length, requires: literal, dynamic, vim });
    queue.push(...literal);
    if (children) queue.push(...childrenOf(src, mod));
  }
  return { modules, report, missing: [...missing].sort() };
}

/**
 * The bundle as the text the page carries, the modules sorted by name, so the same sources give the same bytes.
 * @param {{ engine: Record<string, unknown>, modules: Record<string, string> }} bundle
 */
export function bundleJson({ engine, modules }) {
  const sorted = Object.fromEntries(
    Object.keys(modules)
      .sort()
      .map((k) => [k, modules[k]]),
  );
  return JSON.stringify({ engine, modules: sorted });
}
