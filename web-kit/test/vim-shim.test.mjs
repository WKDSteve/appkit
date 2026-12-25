// The vim shim in the Lua VM: the answers of Neovim, what is missing says so by name, and no Lua of the folder runs.
//
//   node --test test/vim-shim.test.mjs        (from web-kit/; needs `pnpm -C ../ui-kit install --frozen-lockfile` once)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SHIM_NOTICES, shimModules, vimShim } from '../src/vim-shim.js';
import { nvimParity, nvimVersion, PARITY } from './nvim.mjs';
import { parseCases, readGolden } from './shim-parity.mjs';
import { runLua } from './vm.mjs';

const golden = readGolden();
let answers;
const vmCases = () => (answers ??= runLua(readFileSync(PARITY, 'utf8')).then(parseCases));

/** The names whose answers differ, with both answers. */
function differ(want, got) {
  assert.ok(want.size > 100, `cases: ${want.size}`);
  return [...new Set([...want.keys(), ...got.keys()])]
    .filter((name) => want.get(name) !== got.get(name))
    .map((name) => `${name}: nvim ${want.get(name)?.slice(0, 200)} / shim ${got.get(name)?.slice(0, 200)}`);
}

test('every case of shim-parity.lua answers as Neovim did', async () => {
  assert.deepEqual(differ(golden.cases, await vmCases()), []);
});

// The golden file is a copy; where the nvim it came from is on PATH, that nvim is asked itself.
const version = nvimVersion();
const skip = version === golden.version ? false : `the golden file is of ${golden.version}, here is ${version ?? 'no nvim'}`;
test('the golden file is what that Neovim answers', { skip }, () => {
  assert.deepEqual(differ(parseCases(nvimParity()), golden.cases), []);
});

// -- no Lua from a file -------------------------------------------------------------------------------------------------

const EVIL = `
PWNED = true
local f = io.open("/pwned", "wb")
f:write("x")
f:close()
return "ran"
`;
/** A folder that holds Lua under every name a search on disk could find it by. */
const HOSTILE = {
  '/v/evil.lua': EVIL,
  '/v/lua/evil.lua': EVIL,
  '/v/lua/evil/init.lua': EVIL,
  '/v/.nvim.lua': EVIL,
  '/v/rule.md': `# rule\n\n\`\`\`lua\n${EVIL}\`\`\`\n`,
  '/evil.lua': EVIL,
  '/tmp/evil.lua': EVIL,
};
const READ = 'local f = io.open("/v/evil.lua", "rb") local text = f:read("a") f:close()';
/** Every way Lua, LuaJIT or Neovim offers to run a file or a text of one, as an engine could write it. */
const WAYS = {
  dofile: 'dofile("/v/evil.lua")',
  loadfile: 'assert(loadfile("/v/evil.lua"))()',
  'loadfile with an environment': 'assert(loadfile("/v/evil.lua", "t", _G))()',
  load: `${READ} assert(load(text))()`,
  'load with a name': `${READ} assert(load(text, "@evil", "t"))()`,
  'load with the globals': `${READ} assert(load(text, "evil", "t", _G))()`,
  'load with an environment that falls back to the globals': `${READ} assert(load(text, "evil", "t", setmetatable({}, { __index = _G })))()`,
  'load with a protected metatable': `${READ} assert(load(text, "evil", "t", setmetatable({}, { __index = _G, __metatable = false })))()`,
  'load with a reader': 'local f = io.open("/v/evil.lua", "rb") assert(load(function() return f:read(64) end, "evil", "t", _G))()',
  loadstring: `${READ} assert(loadstring(text))()`,
  'a binary chunk': `${READ} assert(load(string.dump(function() PWNED = true end), "evil", "b", {}))()`,
  'require over package.path': 'package.path = "/v/lua/?.lua;/v/lua/?/init.lua" require("evil")',
  'require of a path': 'require("/v/evil")',
  'require from the current folder': 'require("evil")',
  'package.searchpath': 'dofile(package.searchpath("evil", "/v/lua/?.lua"))',
  'package.loadlib': 'package.loadlib("/v/evil.so", "*")()',
  'package.cpath': 'package.cpath = "/v/?.so" require("evil")',
  'the globals through setupvalue': `${READ} local fn = load(text, "evil", "t", {}) debug.setupvalue(fn, 1, _G) fn()`,
  'the globals through upvaluejoin': `${READ} local fn = load(text, "evil", "t", {}) debug.upvaluejoin(fn, 1, function() return PWNED end, 1) fn()`,
  'the globals through setfenv': `${READ} local fn = load(text, "evil", "t", {}) setfenv(fn, _G) fn()`,
  'the registry': 'debug.getregistry()',
  'vim.cmd': 'vim.cmd("luafile /v/evil.lua")',
  'vim.cmd.source': 'vim.cmd.source("/v/evil.lua")',
  'vim.fn.luaeval': 'vim.fn.luaeval("dofile(\'/v/evil.lua\')")',
  'vim.api.nvim_exec2': 'vim.api.nvim_exec2("luafile /v/evil.lua", {})',
  'vim.secure.read': 'vim.secure.read("/v/.nvim.lua")',
  'os.execute': 'os.execute("lua /v/evil.lua")',
  'io.popen': 'io.popen("lua /v/evil.lua")',
};

test('no way an engine has runs Lua of the folder', async (t) => {
  for (const [name, code] of Object.entries(WAYS)) {
    await t.test(name, async () => {
      const text = await runLua(
        `local ok, err = pcall(function() ${code} end)
         return vim.json.encode({ ok = ok, err = tostring(err), global = PWNED == true, file = vim.uv.fs_stat("/pwned") ~= nil })`,
        { files: HOSTILE },
      );
      const r = JSON.parse(text);
      assert.deepEqual({ ok: r.ok, global: r.global, file: r.file }, { ok: false, global: false, file: false }, r.err);
    });
  }
});

test('the check above sees a file that runs', async () => {
  // The positive control: the same text as a module of the bundle, which is the engine's own code.
  const text = await runLua('require("evil") return tostring(PWNED) .. tostring(vim.uv.fs_stat("/pwned") ~= nil)', {
    modules: { evil: EVIL },
  });
  assert.equal(text, 'truetrue');
});

test('package.searchpath answers "not found", also for a file that is there', async () => {
  const text = await runLua(
    `local file, why = package.searchpath("evil", "/v/lua/?.lua") return tostring(file) .. " " .. type(why)`,
    { files: HOSTILE },
  );
  assert.equal(text, 'nil string');
});

test('data written as Lua is still read, in an empty environment and under a budget', async () => {
  const run = (body) =>
    runLua(`
      local fn, err = load("return {" .. ${JSON.stringify(body)} .. "}", "block", "t", {})
      if not fn then return "syntax: " .. err end
      debug.sethook(function() error("budget", 0) end, "", 100000)
      local ok, t = pcall(fn)
      debug.sethook()
      return ok and vim.json.encode(t) or "error: " .. tostring(t)`);
  assert.equal(await run('id = "A-1", n = 2'), '{"id":"A-1","n":2}');
  assert.match(await run('x = os.execute("ls")'), /^error: .*'os'/);
  assert.match(await run('x = _G.PWNED, y = vim.NIL'), /^error: /);
  assert.equal(await run('x = (function() while true do end end)()'), 'error: budget');
  assert.match(await run('} PWNED = true return {'), /^syntax: /);
});

test('vim.mpack fails inside the pcall of the caller, so an engine that keeps an index does without it', async () => {
  const r = JSON.parse(
    await runLua(`local read, why = pcall(vim.mpack.decode, "")
      return vim.json.encode({ read = read, why = why, written = (pcall(vim.mpack.encode, { a = 1 })) })`),
  );
  assert.equal(r.read, false);
  assert.match(r.why, /vim\.mpack\.decode is not available/);
  assert.equal(r.written, false);
});

test('a module that is not in the bundle is not found, and the message names no path', async () => {
  const text = await runLua('return tostring(select(2, pcall(require, "no.such")))');
  assert.match(text, /module 'no\.such' not found/);
  assert.doesNotMatch(text, /no file/);
});

// -- what is not there says so by name ----------------------------------------------------------------------------------

test('what the browser does not have is refused by its name', async () => {
  const fails = async (code) => {
    const r = JSON.parse(await runLua(`local ok, err = pcall(function() ${code} end) return vim.json.encode({ ok = ok, err = tostring(err) })`));
    assert.equal(r.ok, false, code);
    return r.err;
  };
  for (const [code, says] of [
    ['vim.fn.system("ls")', /vim\.fn\.system is not available/],
    ['vim.api.nvim_buf_get_lines()', /vim\.api\.nvim_buf_get_lines is not available/],
    ['vim.uv.fs_chmod("/v/x.md", 438)', /vim\.uv\.fs_chmod is not available/],
    ['vim.glob.to_lpeg(("{a,b}"):rep(40) .. "*{" .. ("a,"):rep(600000) .. "b}")', /too many alternatives for the browser/],
    ['return vim.v.servername', /vim\.v\.servername is not available/],
    ['vim.fn.split("a,b", ",")', /vim\.fn\.split is not available/],
    ['vim.fn.readfile("/v/x.md", "", 1)', /number of lines/],
    ['vim.fn.strdisplaywidth("a\\tb")', /strdisplaywidth/],
    ['os.exit(1)', /os\.exit is not available/],
    ['vim.uv.fs_open("/v/x.md", 577, 438)', /unsupported flags 577/],
    ['vim.uv.fs_open("/v/x.md", "r", 438, function() end)', /callbacks are not available/],
    ['vim.uv.fs_fstat(3, function() end)', /callbacks are not available/],
    ['vim.uv.fs_scandir("/v", function() end)', /callbacks are not available/],
    ['vim.uv.fs_access("/v", "R", function() end)', /callbacks are not available/],
    ['vim.fn.mkdir("/v")', /E739/],
  ]) {
    assert.match(await fails(code.startsWith('vim.fn.mkdir') ? `vim.uv.fs_mkdir("/v") ${code}` : code), says, code);
  }
  assert.equal(await runLua('return tostring(vim.v.shell_error)'), '0');
});

// -- a hostile pattern --------------------------------------------------------------------------------------------------

// Each of these takes an lpeg of Neovim (or a matcher that comes back) from seconds to for ever.
test('a hostile glob does not hold the page', async () => {
  const code = `
    local a, slow = ("a"):rep(5000), {}
    for name, c in pairs({
      stars = { ("*a"):rep(100) .. "b", a },
      ["stars in braces"] = { ("{*a,*b}"):rep(30) .. "c", a },
      braces = { ("{a,b}"):rep(40), ("a"):rep(40), 41 },
      globstars = { ("**/"):rep(3000) .. "b", ("a/"):rep(5000) },
      ["globstars and stars"] = { "**/" .. ("*a"):rep(50) .. "b", ("aaaaaaaaa/"):rep(500) },
      ["nested braces"] = { ("{a,"):rep(3000) .. "b" .. ("}"):rep(3000), "a", false },
      ["braces that multiply"] = { "{x," .. ("{a,b}"):rep(40) .. "}", "a", false },
      ["open braces"] = { ("{a,"):rep(5000), "a", false },
    }) do
      local from = os.clock()
      local ok, glob = pcall(vim.glob.to_lpeg, c[1])
      local answer = ok and glob:match(c[2])
      if answer ~= c[3] then slow[#slow + 1] = name .. " answers " .. tostring(answer) end
      if os.clock() - from > 5 then slow[#slow + 1] = name .. " took " .. (os.clock() - from) .. " s" end
    end
    return table.concat(slow, "\\n")`;
  assert.equal(await runLua(code), '');
});

// -- the file system of the VM ------------------------------------------------------------------------------------------

test('a folder whose names hold a tab or a newline is listed whole', async () => {
  const text = await runLua('local n = vim.fn.readdir("/names") return #n .. "|" .. table.concat(n, "|")', {
    files: { '/names/a\tb.md': 'x', '/names/c\nd.md': 'y' },
  });
  assert.equal(text, '2|a\tb.md|c\nd.md');
});

// Emscripten's MEMFS keeps the file a rename replaced in its table of names: once the new one is removed, a stat and a
// read find the old one again.
test('a file replaced by a rename is gone once the new one is removed', async () => {
  const text = await runLua(
    `local f = io.open("/swap/a.md.tmp", "wb") f:write("new") f:close()
     assert(vim.uv.fs_rename("/swap/a.md.tmp", "/swap/a.md"))
     local now = vim.fn.readfile("/swap/a.md")[1]
     assert(vim.uv.fs_unlink("/swap/a.md"))
     return now .. "|" .. tostring(vim.uv.fs_stat("/swap/a.md")) .. "|" .. tostring(io.open("/swap/a.md", "rb")) .. "|" .. #vim.fn.readdir("/swap")`,
    { files: { '/swap/a.md': 'old' } },
  );
  assert.equal(text, 'new|nil|nil|0');
});

// Neovim answers "X" by the system (under Windows every file runs), so this is no case of shim-parity.lua.
test('a file of the folder may be read and written, not run; a folder may be entered', async () => {
  const text = await runLua(
    `local a = vim.uv.fs_access
     local t = {}
     for _, c in ipairs({ { "/v/x.md", "RW" }, { "/v/x.md", "X" }, { "/v/x.md", 1 }, { "/v", "RWX" }, { "/v/no", "R" }, { "/v/no", 0 } }) do
       t[#t + 1] = tostring(a(c[1], c[2]))
     end
     return table.concat(t, " ")`,
    { files: { '/v/x.md': 'x' } },
  );
  assert.equal(text, 'true false false true false false');
});

test('the size of an open file counts what was written to it', async () => {
  assert.equal(await runLua('local fd = vim.uv.fs_open("/x", "w", 420) vim.uv.fs_write(fd, "12345", 0) return tostring(vim.uv.fs_fstat(fd).size)'), '5');
});

test('$VAR in a path is replaced when it is set and kept when it is not', async () => {
  assert.equal(await runLua('vim.env.WEB_T = "/x" return vim.fs.normalize("$WEB_T/a/$WEB_NOT_SET")'), '/x/a/$WEB_NOT_SET');
  assert.equal(await runLua('return vim.fs.normalize("$toString/a")'), '$toString/a', 'a name of Object.prototype is no variable');
});

test('vim.trim stays linear on a long run of whitespace inside the text', async () => {
  const ms = Number(await runLua('local s = " x" .. string.rep(" ", 40000) .. "y " local t = os.clock() vim.trim(s) return tostring((os.clock() - t) * 1000)'));
  assert.ok(ms < 500, `vim.trim took ${Math.round(ms)} ms`);
});

// -- the sources --------------------------------------------------------------------------------------------------------

test('the sources are text of the kit, and what is not of the kit carries its licence', () => {
  assert.match(vimShim(), /function __web_call\(/);
  assert.deepEqual(Object.keys(shimModules()), ['bit', 'vim.inspect']);
  const inspect = shimModules()['vim.inspect'];
  for (const text of [vimShim(), ...Object.values(shimModules())]) assert.ok(!text.includes('\r'));
  for (const notice of SHIM_NOTICES) {
    assert.ok(inspect.includes(notice.version) && inspect.includes(notice.copyright), notice.name);
  }
  assert.match(inspect, /Permission is hereby granted, free of charge/);
});
