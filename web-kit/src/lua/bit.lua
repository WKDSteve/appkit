-- LuaJIT's `bit` for the Lua 5.4 of the page: the same functions with the same answers, a signed number of 32 bits.
-- Not here: 64-bit cdata (`1LL`), which Lua 5.4 does not have. test/shim-parity.lua holds the answers against Neovim.

-- luacheck: std lua54

local M = {}

-- What LuaJIT makes of a number: rounded to the nearest whole one (a half to the even one), the low 32 bits of it.
-- It is exact up to 2^51, as LuaJIT's is. Text that reads as a number is taken as one.
local function low32(x, n, name)
  local v = type(x) == "string" and tonumber(x) or x
  if type(v) ~= "number" then
    error(("bad argument #%d to '%s' (number expected, got %s)"):format(n, name, type(x)), 3)
  end
  local whole = math.tointeger(v)
  if not whole then
    if v ~= v or v == math.huge or v == -math.huge then
      return 0
    end
    local down = math.floor(v)
    local over = v - down
    if over > 0.5 or (over == 0.5 and down % 2 == 1) then
      down = down + 1
    end
    whole = math.tointeger(down % 0x100000000)
  end
  return whole & 0xffffffff
end

local function signed(v)
  return ((v & 0xffffffff) ~ 0x80000000) - 0x80000000
end

function M.tobit(x)
  return signed(low32(x, 1, "tobit"))
end

function M.bnot(x)
  return signed(~low32(x, 1, "bnot"))
end

function M.bswap(x)
  local v = low32(x, 1, "bswap")
  return signed(v >> 24 | (v >> 8 & 0xff00) | (v << 8 & 0xff0000) | v << 24)
end

-- `n` is the number of digits (8), a negative one asks for capitals.
function M.tohex(x, n)
  local v = low32(x, 1, "tohex")
  local digits = n == nil and 8 or signed(low32(n, 2, "tohex"))
  local count = math.min(math.abs(digits), 254)
  local text = ("%08x"):format(v)
  text = ("0"):rep(count - 8) .. text:sub(-count)
  if count == 0 then
    return ""
  end
  return digits < 0 and text:upper() or text
end

for name, op in pairs({
  band = function(a, b)
    return a & b
  end,
  bor = function(a, b)
    return a | b
  end,
  bxor = function(a, b)
    return a ~ b
  end,
}) do
  M[name] = function(...)
    local v = low32((...), 1, name)
    for i = 2, select("#", ...) do
      v = op(v, low32((select(i, ...)), i, name))
    end
    return signed(v)
  end
end

-- Of the second number the low 5 bits count.
for name, op in pairs({
  lshift = function(v, by)
    return v << by
  end,
  rshift = function(v, by)
    return v >> by
  end,
  arshift = function(v, by)
    return signed(v) >> by
  end,
  rol = function(v, by)
    return v << by | v >> (32 - by)
  end,
  ror = function(v, by)
    return v >> by | v << (32 - by)
  end,
}) do
  M[name] = function(x, by)
    return signed(op(low32(x, 1, name), low32(by, 2, name) & 31))
  end
end

return M
