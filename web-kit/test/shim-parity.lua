-- Cases the vim shim must answer as Neovim does. The same file runs in nvim (LuaJIT) and in the VM (Lua 5.4 with
-- src/lua/vim-shim.lua); both return the same text, one line per case: "<name>\t<value>". test/vim-shim.test.mjs compares
-- the VM with what nvim answered (shim-parity.golden.txt) and, where it finds that nvim, with nvim itself. Only Lua that
-- runs on both: no integer operators, no utf8 library, no goto.

local out = {}

local function utf8char(cp)
  if cp < 0x80 then
    return string.char(cp)
  elseif cp < 0x800 then
    return string.char(0xC0 + math.floor(cp / 0x40), 0x80 + cp % 0x40)
  elseif cp < 0x10000 then
    return string.char(
      0xE0 + math.floor(cp / 0x1000),
      0x80 + math.floor(cp / 0x40) % 0x40,
      0x80 + cp % 0x40
    )
  end
  return string.char(
    0xF0 + math.floor(cp / 0x40000),
    0x80 + math.floor(cp / 0x1000) % 0x40,
    0x80 + math.floor(cp / 0x40) % 0x40,
    0x80 + cp % 0x40
  )
end

local function hex(s)
  return (s:gsub(".", function(c)
    return string.format("%02x", c:byte())
  end))
end

-- One form for every value, the same on LuaJIT and Lua 5.4: a whole number without ".0", a string with every byte
-- outside [A-Za-z0-9 ] as \xHH, a table with its keys sorted, `vim.NIL` and `vim.empty_dict()` named.
local function ser(v)
  if v == vim.NIL then
    return "NIL"
  end
  local t = type(v)
  if t == "string" then
    return '"'
      .. v:gsub("[^A-Za-z0-9 ]", function(c)
        return string.format("\\x%02x", c:byte())
      end)
      .. '"'
  elseif t == "number" then
    if v == math.floor(v) and math.abs(v) < 2 ^ 53 then
      return string.format("%d", v)
    end
    return string.format("%.17g", v)
  elseif t == "table" then
    if next(v) == nil then
      return getmetatable(v) == vim._empty_dict_mt and "{}d" or "{}"
    end
    local items = {}
    for k, val in pairs(v) do
      items[#items + 1] = ser(k) .. "=" .. ser(val)
    end
    table.sort(items)
    return "{" .. table.concat(items, ",") .. "}"
  end
  return t == "boolean" and tostring(v) or t
end

local function case(name, fn)
  local ok, a, b = pcall(fn)
  out[#out + 1] = name
    .. "\t"
    .. (ok and (ser(a) .. (b ~= nil and (" | " .. ser(b)) or "")) or "error")
end

-- bit
do
  local bit = require("bit")
  local NUMBERS = {
    0,
    1,
    -1,
    0x7f,
    0xdeadbeef,
    0x12345678,
    2 ^ 31,
    -2 ^ 31,
    -2 ^ 31 - 1,
    2 ^ 32,
    2 ^ 32 + 5,
    2 ^ 51,
    -2 ^ 40 - 3,
    0.5,
    1.5,
    2.5,
    -0.5,
    -1.5,
    -2.5,
    0.4999,
    math.huge,
    -math.huge,
    "7",
    "0x10",
  }
  for _, name in ipairs({ "tobit", "bnot", "bswap", "tohex" }) do
    case("bit." .. name, function()
      local r = {}
      for i, x in ipairs(NUMBERS) do
        r[i] = tostring(bit[name](x))
      end
      return table.concat(r, " ")
    end)
  end
  for _, name in ipairs({
    "band",
    "bor",
    "bxor",
    "lshift",
    "rshift",
    "arshift",
    "rol",
    "ror",
  }) do
    case("bit." .. name, function()
      local r = {}
      for _, x in ipairs(NUMBERS) do
        for _, y in ipairs(NUMBERS) do
          r[#r + 1] = tostring(bit[name](x, y))
        end
      end
      for by = -33, 33 do
        r[#r + 1] = tostring(bit[name](0x92345678, by))
      end
      return table.concat(r, " ")
    end)
    case("bit." .. name .. ".one", function()
      return bit[name](5)
    end)
    case("bit." .. name .. ".three", function()
      return bit[name](7, 13, 6)
    end)
    for _, bad in ipairs({ { "nil" }, { "text", "x" }, { "table", {} }, { "boolean", true } }) do
      case("bit." .. name .. "." .. bad[1], function()
        return bit[name](1, bad[2])
      end)
    end
  end
  case("bit.none", function()
    return bit.band()
  end)
  for _, n in ipairs({ 0, 1, -1, 4, 8, -8, 9, -9, 20, 1.5, 300, -2147483648 }) do
    case("bit.tohex." .. n, function()
      return bit.tohex(0xdeadbeef, n)
    end)
  end
  case("bit.names", function()
    local names = {}
    for name in pairs(bit) do
      names[#names + 1] = name
    end
    table.sort(names)
    return table.concat(names, " "), rawequal(_G.bit, bit)
  end)
end

-- sentinels
case("nil.type", function()
  return type(vim.NIL), tostring(vim.NIL)
end)
case("nil.index", function()
  return vim.NIL.x
end)

-- strings
for i, s in ipairs({ "  a b \n\t", " \n ", "", "x", "a\0 b ", "\n\n  über  \n" }) do
  case("trim." .. i, function()
    return vim.trim(s)
  end)
end
-- a long run of whitespace inside the text: `gsub("%s+$", "")` would try every position of it (quadratic)
case("trim.long", function()
  return #vim.trim(" x" .. string.rep(" ", 20000) .. "y ")
end)
local splits = {
  { "a,b,,c", "," },
  { ",a,,b,", ",", { trimempty = true } },
  { "a.b", ".", { plain = true } },
  { "a.b", "." },
  { "abc", "" },
  { "a  b\tc", "%s+" },
  { "a\nb\n", "\n", { plain = true } },
  { "a,b", ",*" },
  { "x", "," },
  { "", "," },
}
for i, a in ipairs(splits) do
  case("split." .. i, function()
    return vim.split(a[1], a[2], a[3])
  end)
end
case("startswith", function()
  return {
    vim.startswith("abc", "ab"),
    vim.startswith("abc", ""),
    vim.endswith("abc", "bc"),
    vim.endswith("abc", ""),
  }
end)
case("pesc", function()
  return vim.pesc("a.b%c(d)[e]^$*+-?")
end)

-- tables
case("deep.empty", function()
  return vim.tbl_deep_extend("force", { a = { x = 1 } }, { a = {} })
end)
case("deep.list", function()
  return vim.tbl_deep_extend("force", { a = { 1, 2 } }, { a = { 3 } })
end)
case("deep.keep", function()
  return vim.tbl_deep_extend("keep", { a = { x = 1 } }, { a = { x = 2, y = 3 }, b = 4 })
end)
case("deep.error", function()
  return vim.tbl_deep_extend("error", { a = 1 }, { a = 2 })
end)
case("extend.fn", function()
  return vim.tbl_extend(function(_, prev, v)
    return (prev or 0) + v
  end, { a = 1 }, { a = 2, b = 3 })
end)
case("extend.empty_dict", function()
  return vim.tbl_extend("force", vim.empty_dict(), {})
end)
case("islist", function()
  return {
    vim.islist({}),
    vim.islist(vim.empty_dict()),
    vim.islist({ 1, 2 }),
    vim.islist({ 1, nil, 3 }),
    vim.islist({ a = 1 }),
    vim.islist({ [1] = 1, [3] = 3 }),
    vim.islist(vim.NIL),
  }
end)
case("deepcopy", function()
  local t = vim.empty_dict()
  local c = vim.deepcopy({ a = { b = { 1, 2 } }, e = t })
  return c, getmetatable(c.e) == vim._empty_dict_mt
end)
case("tbl", function()
  local keys = vim.tbl_keys({ a = 1, b = 2 })
  table.sort(keys)
  return {
    keys,
    vim.tbl_contains({ 1, 2 }, 2),
    vim.tbl_count({ a = 1, 2 }),
    vim.tbl_get({ a = { b = 3 } }, "a", "b"),
    vim.tbl_isempty({}),
    vim.list_slice({ 1, 2, 3, 4 }, 2, 3),
    vim.list_extend({ 1 }, { 2, 3 }),
  }
end)

-- JSON
local encodes = {
  {},
  vim.empty_dict(),
  { 1, 2 },
  { a = vim.NIL },
  3,
  3.5,
  0.1,
  1e20,
  -0.0,
  123456789012345,
  1 / 3,
  'a/b"\n\127ä\0\1',
  -- (no table with several keys: Neovim writes them in hash order)
}
for i, v in ipairs(encodes) do
  case("json.encode." .. i, function()
    return vim.json.encode(v)
  end)
end
local decodes = {
  '{"a":null,"b":[],"c":{},"n":3,"f":3.0,"e":1e2,"m":-2.5}',
  '"\\u00e4\\ud83d\\ude00\\n\\/"',
  "[1-]",
  "[1e]",
  "[1,]",
  "{",
  '"\\u12"',
  "tru",
  " [ 1 , 2 ] ",
  "[1] x",
}
for i, s in ipairs(decodes) do
  case("json.decode." .. i, function()
    return vim.json.decode(s)
  end)
end

-- paths
for i, p in ipairs({ "/a/./b/../c/", "a/../../b", "/", "./x", "a//b", "", "/..", "/../a", "a/.." }) do
  case("normalize." .. i, function()
    return vim.fs.normalize(p)
  end)
end
for i, p in ipairs({ "/a", "a", "/a/b/", "/", "a/b", "a//b", "/a/b.c" }) do
  case("dirname." .. i, function()
    return vim.fs.dirname(p), vim.fs.basename(p)
  end)
end
case("joinpath", function()
  return {
    vim.fs.joinpath("foo/", "/bar"),
    vim.fs.joinpath("", "after/plugin"),
    vim.fs.joinpath("a", "b", "c"),
  }
end)
for i, a in ipairs({
  { "/x/y.tar.gz", ":t:r" },
  { "/x/y.tar.gz", ":e" },
  { "y", ":h" },
  { "/a/b/", ":t" },
  { "/a/b/", ":h" },
  { "/x.y/z", ":r" },
  { "/x/.hidden", ":e" },
  { "a/b", ":h:h" },
}) do
  case("fnamemodify." .. i, function()
    return vim.fn.fnamemodify(a[1], a[2])
  end)
end

-- characters
for i, a in ipairs({
  { "äöü", 1, 1 },
  { "äöü", -1, 2 },
  { "abc", 5 },
  { "abc", 0 },
  { "aé", 1, 5 },
}) do
  case("strcharpart." .. i, function()
    return vim.fn.strcharpart(a[1], a[2], a[3])
  end)
end
case("strchars", function()
  return { vim.fn.strchars("äöü"), vim.fn.strchars(""), vim.fn.strchars("a😀") }
end)
-- a byte that is no UTF-8 (Windows-1252 among UTF-8) is one character, a cut never splits a character
case("strchars.bad", function()
  return {
    vim.fn.strchars("ü\228xyz"),
    vim.fn.strcharpart("ü\228xyz", 0, 2),
    vim.fn.strcharpart("ü\228xyz", 1, 2),
    vim.fn.strchars("\195"),
    vim.fn.strcharpart("a\226\130b", 1, 1),
  }
end)

-- numbers read from text: LuaJIT shows a whole one without ".0"
case("tonumber", function()
  return {
    tostring(tonumber("2.0")),
    tostring(tonumber("2.5")),
    tostring(tonumber("1e2")),
    tostring(tonumber("0x10")),
    tostring(tonumber("ff", 16)),
    tostring(tonumber("x")),
  }
end)

-- the editor bits the engine may ask
case("has", function()
  return { vim.fn.has("nvim"), vim.fn.has("nvim-0.10") }
end)
case("wait", function()
  local ran = false
  vim.schedule(function()
    ran = true
  end)
  return vim.wait(10, function()
    return ran
  end), ran
end)
case("tolower.text", function()
  return vim.fn.tolower("ÄÖÜẞ Übersicht İ Ⱥ K ÆØÅ ΣΑΒ ДЖ")
end)
case("tolower.codepoints", function()
  local changed = {}
  for cp = 0x41, 0x1FFFF do
    if cp < 0xD800 or cp > 0xDFFF then
      local c = utf8char(cp)
      local l = vim.fn.tolower(c)
      if l ~= c then
        changed[#changed + 1] = string.format("%x:%s", cp, hex(l))
      end
    end
  end
  return #changed .. " " .. table.concat(changed, ";")
end)
case("tolower.bytes", function()
  local res = {}
  for b = 0x80, 0xFF do
    res[#res + 1] = hex(vim.fn.tolower(string.char(b) .. "x"))
  end
  for _, s in ipairs({
    "\195",
    "\226\130",
    "\237\160\128",
    "\192\128",
    "\244\144\128\128",
    "\195\132\132",
    "\193\129",
  }) do
    res[#res + 1] = hex(vim.fn.tolower("A" .. s .. "Bx"))
  end
  return table.concat(res, ";")
end)

-- inspect: its output reaches the documents ("got ...")
local inspects = {
  'a\nb"c\\',
  "it's",
  4.5,
  { 1, x = { y = "z" } },
  vim.NIL,
  vim.empty_dict(),
  { 1, 2, { a = 1 } },
  "\0\1\127",
}
for i, v in ipairs(inspects) do
  case("inspect." .. i, function()
    return vim.inspect(v)
  end)
end
case("inspect.depth", function()
  return vim.inspect({ a = { b = { c = 1 } } }, { depth = 1 })
end)

-- digests
case("sha256", function()
  return {
    vim.fn.sha256(""),
    vim.fn.sha256("abc"),
    vim.fn.sha256(string.rep("a", 1000)),
    vim.fn.sha256("äöü\0"),
  }
end)

-- ── file descriptors: what the engine's writes (create_exclusive, write_atomic, with_lock, copy) rely on ──────
-- A fresh path per case (the temp folder of nvim, /tmp of the VM); every case removes what it made.
local uv = vim.uv or vim.loop
local function fresh()
  return vim.fn.tempname()
end

-- the error word before the colon of a libuv message ("EEXIST: file already exists: <path>"): the engine matches it
local function word(err)
  return type(err) == "string" and err:match("^(%u+):") or tostring(err)
end

local function slurp(path)
  local fd = uv.fs_open(path, "r", 438)
  if not fd then
    return nil
  end
  local text = uv.fs_read(fd, 1000, 0)
  uv.fs_close(fd)
  return text
end

case("fd.roundtrip", function()
  local path = fresh()
  local fd = uv.fs_open(path, "wx", 420)
  local wrote = uv.fs_write(fd, "abc\0def\255", 0)
  local synced = uv.fs_fsync(fd)
  local closed = uv.fs_close(fd)
  local text = slurp(path)
  local size = uv.fs_stat(path).size
  os.remove(path)
  return { wrote, synced, closed, text, size }
end)

-- "X" is left out: Neovim answers it by the system
case("fs_access", function()
  local path = fresh()
  uv.fs_close(uv.fs_open(path, "w", 420))
  local r = {}
  for _, mode in ipairs({ "R", "w", "rW", "", "q", "Rq", 0, 2, 4, 6, 8, 6.5, false, true }) do
    local ok, may = pcall(uv.fs_access, path, mode or nil)
    r[#r + 1] = ok and tostring(may) or "error"
  end
  os.remove(path)
  r[#r + 1] = tostring(uv.fs_access(path, "R")) .. select("#", uv.fs_access(path, "R"))
  r[#r + 1] = tostring(pcall(uv.fs_access, nil, "R"))
  return table.concat(r, " ")
end)

case("fd.exclusive", function()
  local path = fresh()
  local fd = uv.fs_open(path, "wx", 420)
  uv.fs_write(fd, "first", 0)
  uv.fs_close(fd)
  local again, err, code = uv.fs_open(path, "wx", 420)
  local kept = slurp(path)
  os.remove(path)
  return { again, word(err), code, kept }
end)

case("fd.missing", function()
  local path = fresh()
  local fd, err, code = uv.fs_open(path, "r", 438)
  return { fd, word(err), code }
end)

case("fd.truncate", function()
  local path = fresh()
  local fd = uv.fs_open(path, "w", 420)
  uv.fs_write(fd, "long old text", 0)
  uv.fs_close(fd)
  fd = uv.fs_open(path, "w", 420)
  uv.fs_write(fd, "new", 0)
  uv.fs_close(fd)
  local text = slurp(path)
  os.remove(path)
  return text
end)

case("fd.offset", function()
  local path = fresh()
  local fd = uv.fs_open(path, "w", 420)
  uv.fs_write(fd, "abcdef", 0)
  uv.fs_write(fd, "XY", 2)
  uv.fs_close(fd)
  local text = slurp(path)
  os.remove(path)
  return text
end)

case("fd.sequential", function()
  local path = fresh()
  local fd = uv.fs_open(path, "w", 420)
  uv.fs_write(fd, "one,", -1)
  uv.fs_write(fd, "two", -1)
  uv.fs_close(fd)
  local text = slurp(path)
  os.remove(path)
  return text
end)

case("fd.append", function()
  local path = fresh()
  local fd = uv.fs_open(path, "w", 420)
  uv.fs_write(fd, "first;", 0)
  uv.fs_close(fd)
  fd = uv.fs_open(path, "a", 420)
  uv.fs_write(fd, "second", -1)
  uv.fs_close(fd)
  local text = slurp(path)
  os.remove(path)
  return text
end)

case("fd.read", function()
  local path = fresh()
  local fd = uv.fs_open(path, "w", 420)
  uv.fs_write(fd, "0123456789", 0)
  uv.fs_close(fd)
  fd = uv.fs_open(path, "r", 438)
  local head = uv.fs_read(fd, 4, 0)
  local middle = uv.fs_read(fd, 3, 5)
  local tail = uv.fs_read(fd, 100, 8)
  local eof = uv.fs_read(fd, 10, 10)
  uv.fs_close(fd)
  os.remove(path)
  return { head, middle, tail, eof }
end)

case("fd.closed", function()
  local path = fresh()
  local fd = uv.fs_open(path, "w", 420)
  uv.fs_close(fd)
  local ok, err, code = uv.fs_close(fd)
  local w, werr, wcode = uv.fs_write(fd, "x", 0)
  os.remove(path)
  return { ok, word(err), code, w, word(werr), wcode }
end)

case("copyfile", function()
  local from, to = fresh(), fresh()
  local fd = uv.fs_open(from, "w", 420)
  uv.fs_write(fd, "payload\0\255", 0)
  uv.fs_close(fd)
  local copied = uv.fs_copyfile(from, to, { excl = true })
  local same = slurp(to)
  local again, err, code = uv.fs_copyfile(from, to, { excl = true })
  fd = uv.fs_open(from, "w", 420)
  uv.fs_write(fd, "second", 0)
  uv.fs_close(fd)
  local over = uv.fs_copyfile(from, to)
  local replaced = slurp(to)
  local none, nerr, ncode = uv.fs_copyfile(fresh(), fresh())
  os.remove(from)
  os.remove(to)
  return { copied, same, again, word(err), code, over, replaced, none, word(nerr), ncode }
end)

case("fd.stat", function()
  local path = fresh()
  local fd = uv.fs_open(path, "w", 420)
  uv.fs_close(fd)
  local st = uv.fs_stat(path)
  os.remove(path)
  local gone, err, code = uv.fs_stat(path)
  -- the permission bits differ between machines; that there are some, and the type, do not
  return { st.type, type(st.mode), st.mode % 4096 > 0, type(st.mtime.sec), gone, word(err), code }
end)

case("pid", function()
  local pid = uv.os_getpid()
  return { type(pid), pid > 0, pid == math.floor(pid) }
end)

local function write(path, text)
  local f = assert(io.open(path, "wb"))
  f:write(text)
  f:close()
end

case("deep_equal", function()
  local d = vim.deep_equal
  return {
    d({ 1, { a = "x" } }, { 1, { a = "x" } }),
    d({ 1 }, { 1, 2 }),
    d({ 1, 2 }, { 1 }),
    d({ a = false }, {}),
    d({}, { a = false }),
    d(1, "1"),
    d(vim.empty_dict(), {}),
    d(vim.NIL, vim.NIL),
    d(nil, nil),
    d({}, nil),
  }
end)

case("readfile", function()
  local path = fresh()
  local res = {}
  for i, text in ipairs({
    "",
    "\n",
    "a",
    "a\n",
    "a\nb\n\n",
    "a\r\nb\r\r\n",
    "a\rb\r",
    "a\0b\n",
    "\239\187\191a\nb\239\187\191c\n",
    "\228\255\n",
  }) do
    write(path, text)
    res[2 * i - 1] = vim.fn.readfile(path)
    res[2 * i] = vim.fn.readfile(path, "b")
  end
  os.remove(path)
  return res
end)

case("readfile.missing", function()
  local path = fresh()
  local ok, err = pcall(vim.fn.readfile, path)
  return { ok, (tostring(err):find("E484: Can't open file " .. path, 1, true) ~= nil) }
end)

case("fstat", function()
  local path = fresh()
  write(path, "12345")
  local fd = uv.fs_open(path, uv.constants.O_RDONLY, 438)
  local st = uv.fs_fstat(fd)
  local text = uv.fs_read(fd, 3, 0)
  uv.fs_close(fd)
  local gone, _, code = uv.fs_fstat(fd)
  os.remove(path)
  return { st.type, st.size, text, gone == nil, code }
end)

case("char2nr", function()
  local f = vim.fn.char2nr
  return { f(""), f("a"), f("\195\164x"), f("\228x"), f("\226\130"), f("\240\159\152\128") }
end)

-- The class of every code point; control characters and Latin-1 with the default 'iskeyword'.
case("charclass.codepoints", function()
  local res, last = {}, nil
  for cp = 1, 0x10FFFF do
    if cp < 0xD800 or cp > 0xDFFF then
      local c = vim.fn.charclass(utf8char(cp))
      if c ~= last then
        res[#res + 1] = string.format("%x:%x", cp, c)
        last = c
      end
    end
  end
  return table.concat(res, " ")
end)

case("charclass.bytes", function()
  return { vim.fn.charclass(""), vim.fn.charclass("\228"), vim.fn.charclass("\226\130") }
end)

case("split.characters", function()
  local res = {}
  for i, text in ipairs({
    "",
    "ab c",
    "a\r\nb\n",
    "e\204\129x\204\129\204\163", -- combining marks
    "\204\129a", -- a mark with nothing before it
    "Gr\195\182\195\159e \195\151 \226\128\158\195\164\226\128\156 \230\188\162\229\173\151",
    "a\228\nb\226\130c", -- bytes that are no UTF-8
    "\240\159\145\169\226\128\141\240\159\146\187!", -- woman, joiner, laptop
    "\240\159\135\166\240\159\135\185\240\159\135\169\240\159\135\170", -- two flags
    "\225\132\146\225\133\161\225\134\171", -- a Hangul syllable of three letters
    "\224\164\149\224\165\141\224\164\183", -- a Devanagari conjunct
    "\226\157\164\239\184\143a",
    "\195\164\r\nbc", -- ASCII in a text that is not
  }) do
    res[i] = vim.fn.split(text, "\\zs")
  end
  return res
end)

-- vim.glob: what a pattern matches, and which ones are none
local GLOB_TEXTS = {
  "",
  "a",
  "b",
  "aa",
  "aaa",
  "xaya",
  "xayab",
  "a/",
  "a/b",
  "b/a",
  "a/b/c",
  "b/ab",
  "#a",
  "a/x/y/b.md",
  "docs/a.md",
  "docs/sub/a.md",
  "docs",
  "src/x.ts",
  "src/x.js",
  "src/x.lua",
  "pages/i.tsx",
  "pages/[id].tsx",
  "*",
  "[]",
  "[!]",
  "[",
  "\195\164",
  "\195\188",
  "\228",
  "{a,b}",
  "a,b",
  "\237\160\128",
}
for _, pattern in ipairs({
  "",
  "/",
  "a",
  "a/",
  "a/b",
  "*",
  "*a*a",
  "*a*b*a",
  "a*",
  "?",
  "??",
  "**",
  "**/",
  "**/a",
  "**/**/a",
  "a/**",
  "a/**/b.md",
  "**/a/**",
  "a**",
  "**a",
  "docs/**/*.md",
  "docs/*.md",
  "src/x.{ts,js}",
  "src/{x,y}.{ts,js}",
  "{a,b}",
  "{a/b,b}/c",
  "{a,{b,aa}}",
  "{a}",
  "{}",
  "{x{a,b}}",
  "{a,b",
  "a,b",
  "a}",
  "{,a}",
  "{a,**/b}",
  "{**/a,b}/x",
  "{*,b}/a",
  "{a,b}{a,b}",
  "pages/[id].tsx",
  "[a-b]",
  "[!a]",
  "[!a-b]",
  "[]",
  "[!]",
  "[",
  "a]",
  "[b-a]",
  "[/]",
  "[a-]",
  "[-a]",
  "[\195\164-\195\188]",
  "[!\195\164]",
  "[\228]",
  "[a-\244\191\191\191]",
  "[\237\160\128-\238\128\128]",
  "\195\164",
  "@*",
  "@[a]",
  "@{a,b@}",
  "a@",
  "#a",
  "#a/b",
  "{a,[}",
  "{[,a}",
  "{a,[,b}",
  "{a,[,b,b}",
  "{a,b,[,b}",
  "{a,[}b]",
  "{a,[b-a]}",
}) do
  pattern = pattern:gsub("@", string.char(92))
  case("glob:" .. pattern:gsub("[^%w%*%?%[%]{},!/#%-]", hex), function()
    local glob = vim.glob.to_lpeg(pattern)
    local hits = {}
    for _, text in ipairs(GLOB_TEXTS) do
      local after = glob:match(text)
      if after then
        hits[#hits + 1] = text .. "=" .. after
      end
    end
    return hits
  end)
end

-- Patterns nobody would think of, the same ones on both sides: a digest per part, so a difference says where to look.
do
  local seed = 12345
  local function pick(list, n)
    local parts = {}
    for i = 1, n do
      seed = (seed * 1103 + 12289) % 1048573
      parts[i] = list[math.floor(seed / 7) % #list + 1]
    end
    return table.concat(parts)
  end
  local PARTS = {
    "a",
    "b",
    "a",
    "c",
    "*",
    "*",
    "**",
    "/",
    "/",
    "**/",
    "/**",
    "?",
    "{a,b}",
    "{",
    "}",
    ",",
    "[",
    "]",
    "[a-b]",
    "[!a]",
    "{a,b/c}",
    "{*,b}",
    "{**/a,b}",
    "#",
    "!",
    "-",
    string.char(92),
    "\195\164",
    "[\195\164-\195\188]",
    "{a,{b,c}}",
    "{,a}",
  }
  local LETTERS = { "a", "b", "a", "b", "/", "/", "c", "\195\164", "{", "*", "#", "[", "]" }
  for part = 1, 8 do
    case("glob.random." .. part, function()
      local res = {}
      for i = 1, 500 do
        local pattern = pick(PARTS, i % 7 + 1)
        local ok, glob = pcall(vim.glob.to_lpeg, pattern)
        local line = { pattern, tostring(ok) }
        for k = 1, 10 do
          local text = pick(LETTERS, k % 7)
          line[#line + 1] = ok and tostring(glob:match(text)) or nil
        end
        res[i] = table.concat(line, " ")
      end
      return table.concat(res, "\n")
    end)
  end
end

return table.concat(out, "\n")
