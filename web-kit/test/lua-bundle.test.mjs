// The bundle of an engine's Lua sources: which requires count, what the comments leave, which file a module is, and
// which modules the closure takes. The cases of the lexer are those of tasks-desktop's ui/web/engine-bundle.test.mjs.
//
//   node --test test/lua-bundle.test.mjs        (from web-kit/; needs git)

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  bundleJson,
  checkout,
  childrenOf,
  gitFiles,
  lex,
  luaBundle,
  luaFiles,
  parseLock,
  requiresOf,
  stripComments,
} from '../src/lua-bundle.js';

const SOURCE = [
  'local a = "--" .. require("a.b")',
  '-- require("comment.line")',
  '--[[ require("comment.block") ]]',
  '--[==[ ]] require("comment.level") ]==]',
  '--[[ a block comment',
  '   over three lines: require("comment.multi")',
  ']] local after = 1',
  'local s = [[ require("in.long.string") -- ]] local c = require "c"',
  "local ok, f = pcall(require, 'f.optional')",
  'local ok2, g = pcall(require, "g." .. name)',
  "local i = require('i').x",
  'local d = require(name)',
  'local e = "it\'s \\"--\\" " .. require("e")',
].join('\n');

test('requires are read from the code: not from comments or strings, pcall(require, "x") counts', () => {
  const { literal, dynamic } = requiresOf(lex(SOURCE).tokens);
  assert.deepEqual(literal, ['a.b', 'c', 'f.optional', 'i', 'e']);
  assert.deepEqual(dynamic, ['g....', 'name...']);
});

test('comments go, every line stays where it was', () => {
  const { comments } = lex(SOURCE);
  const code = stripComments(SOURCE, comments);
  assert.equal(code.split('\n').length, SOURCE.split('\n').length);
  assert.ok(!code.includes('comment.'), code);
  assert.ok(code.includes('local s = [[ require("in.long.string") -- ]] local c = require "c"'), 'a long string keeps its "--"');
  assert.ok(code.includes('local a = "--" .. require("a.b")'), 'a quoted "--" is no comment');
  assert.equal(code.split('\n').findIndex((l) => l.includes('local after = 1')), 6, 'the code after a block comment keeps its line');
});

test('a source the lexer cannot finish is an error, not a bundle that lost its tail', () => {
  assert.throws(() => lex('local s = [[ never closed'), /unfinished long bracket/);
  assert.throws(() => lex('local s = "two\nlines"'), /unfinished string/);
  // the last string of a file without its closing quote: everything after it would be taken as the string
  assert.throws(() => lex('local m = require("x")\nlocal s = "open'), /unfinished string/);
});

test('the lock: its keys, the commits must be full hashes', () => {
  const text = ['# the engine', `commit = ${'a'.repeat(40)}`, `lib_commit = ${'b'.repeat(40)}`, 'routes = map  check', ''].join('\r\n');
  const lock = parseLock(text, { commits: ['commit', 'lib_commit'] });
  assert.deepEqual(lock, { commit: 'a'.repeat(40), lib_commit: 'b'.repeat(40), routes: 'map  check' });
  assert.throws(() => parseLock(`commit = ${'a'.repeat(39)}`), /engine\.lock: commit must be full commit hashes/);
  assert.throws(() => parseLock(`commit = ${'a'.repeat(40)}`, { commits: ['commit', 'lib_commit'], name: 'x.lock' }), /x\.lock: lib_commit/);
});

test('a checkout is named by its variable, else found below REPOS_DIR', () => {
  assert.equal(checkout('E', 'tasks.nvim', { E: '/here', REPOS_DIR: '/repos' }), '/here');
  assert.equal(checkout('E', 'tasks.nvim', { REPOS_DIR: '/repos' }), join('/repos', 'tasks.nvim'));
  assert.throws(() => checkout('E', 'tasks.nvim', {}), /E or REPOS_DIR must name the tasks\.nvim checkout/);
});

function repo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'appkit-web-lua-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const git = (...args) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.quotepath=true', ...args], {
      encoding: 'utf8',
    });
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'fixture');
  return { dir, head: git('rev-parse', 'HEAD').trim(), git };
}

test('the files come from the commit, not from the working tree; a path outside ASCII is found', (t) => {
  const { dir, head } = repo(t, { 'lua/a.lua': 'return "committed"', 'lua/äöü.lua': 'return "umlaut"', 'other/x.txt': 'x' });
  writeFileSync(join(dir, 'lua', 'a.lua'), 'return "changed in the tree"');
  writeFileSync(join(dir, 'lua', 'b.lua'), 'return "not committed"');
  const files = gitFiles(dir, head, ['lua/']);
  assert.deepEqual([...files.keys()].sort(), ['lua/a.lua', 'lua/äöü.lua']);
  assert.equal(Buffer.from(files.get('lua/a.lua')).toString('utf8'), 'return "committed"');
  assert.equal(gitFiles(dir, head, ['none/']).size, 0, 'a prefix without files is an empty map');
});

test('module names: x.lua wins over x/init.lua, another folder is part of the name', (t) => {
  const { dir, head } = repo(t, {
    'lua/plain.lua': 'return "plain"',
    'lua/plain/init.lua': 'return "init"',
    'lua/only/init.lua': 'return "only init"',
    'lua/äöü.lua': 'return "umlaut"',
    'lua/readme.md': 'not lua',
    'standalone/shim.lua': 'return "shim"',
  });
  const files = luaFiles(dir, head, ['lua/', 'standalone/']);
  assert.equal(files.get('plain'), 'return "plain"');
  assert.equal(files.get('only'), 'return "only init"');
  assert.equal(files.get('äöü'), 'return "umlaut"');
  assert.equal(files.get('standalone.shim'), 'return "shim"');
  assert.deepEqual([...luaFiles(dir, head).keys()].sort(), ['only', 'plain', 'äöü'], 'lua/ alone by default');
});

const ENGINE = new Map([
  ['app.api', '-- the entry\nlocal core = require("app.core")\nlocal lib = require("lib.json")\nreturn vim.trim(vim.fn.fnamemodify("x", ":t"))'],
  ['app.core', 'local p = pcall(require, "app.optional")\nlocal b = require("app.backend." .. name)\nreturn {}'],
  ['app.unused', 'return "never required"'],
  ['app.backend.md', 'return require("app.ts")'],
  ['app.backend.lua', 'return {}'],
  ['app.backend.@types', 'return {}'],
  ['app.ts', 'return {}'],
]);
const LIB = new Map([
  ['lib.json', 'return require("lib.json.encode")'],
  ['lib.json.encode', 'return {}'],
  ['lib.json.decode', 'return {}'],
  ['app.core', 'return "the engine has it first"'],
]);

test('the closure of the entries: literal requires, from the first source that has a module', () => {
  const made = luaBundle({ sources: [ENGINE, LIB], entries: ['app.api'] });
  assert.deepEqual(Object.keys(made.modules).sort(), ['app.api', 'app.core', 'lib.json', 'lib.json.encode']);
  assert.match(made.modules['app.core'], /pcall\(require/);
  assert.deepEqual(made.missing, ['app.optional']);
  assert.equal(made.modules['app.api'].startsWith('\n'), true, 'the comment went, its line stayed');
  const api = made.report.find((r) => r.mod === 'app.api');
  assert.deepEqual(api.vim, ['fn.fnamemodify', 'trim']);
  assert.deepEqual(made.report.find((r) => r.mod === 'app.core').dynamic, ['app.backend....']);
  assert.equal(luaBundle({ sources: [ENGINE, LIB], entries: ['app.api'], strip: false }).modules['app.api'], ENGINE.get('app.api'));
});

test('whole trees, children and what is left out', () => {
  const whole = luaBundle({ sources: [ENGINE, LIB], entries: ['app.api'], whole: ['app.backend'], leftOut: ['app.ts'] });
  assert.ok('app.backend.md' in whole.modules && 'app.backend.lua' in whole.modules, 'the tree is whole');
  assert.ok(!('app.backend.@types' in whole.modules), 'annotations are not bundled');
  assert.ok(!('app.ts' in whole.modules) && !whole.missing.includes('app.ts'), 'left out, and not missing');
  const kids = luaBundle({ sources: [ENGINE, LIB], entries: ['lib.json'], children: true });
  assert.deepEqual(Object.keys(kids.modules).sort(), ['lib.json', 'lib.json.decode', 'lib.json.encode']);
  assert.deepEqual(childrenOf(ENGINE, 'app.backend').sort(), ['app.backend.lua', 'app.backend.md']);
  assert.deepEqual(childrenOf(ENGINE, 'app'), ['app.api', 'app.core', 'app.unused', 'app.ts'], 'direct children only');
});

test('a module named like a field of Object is bundled once and from its source', () => {
  const made = luaBundle({ sources: [new Map([['toString', 'return 1'], ['main', 'require("toString")']])], entries: ['main'] });
  assert.deepEqual(Object.keys(made.modules).sort(), ['main', 'toString']);
});

test('the same bundle gives the same bytes, whatever order the modules were found in', () => {
  const a = bundleJson({ engine: { commit: 'c' }, modules: { b: '2', a: '1' } });
  const b = bundleJson({ engine: { commit: 'c' }, modules: { a: '1', b: '2' } });
  assert.equal(a, b);
  assert.equal(a, '{"engine":{"commit":"c"},"modules":{"a":"1","b":"2"}}');
});
