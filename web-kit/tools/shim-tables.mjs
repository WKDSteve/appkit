// Make the two tables of src/lua/vim-shim.lua from Neovim itself and print their rows: LOWER, every code point up to
// U+1FFFF that `vim.fn.tolower` changes, as runs { first, last, step, delta }; CLASS, the classes of
// `vim.fn.charclass` as runs of the first code point and the class.
//
//   node tools/shim-tables.mjs        (from web-kit/; needs nvim on PATH)
//
// Run it when Neovim's tables change (the comparison with nvim in test/vim-shim.test.mjs tells) and put the rows
// between `local LOWER = {` or `local CLASS = {` and `}`.

import { nvimLua } from '../test/nvim.mjs';

const DUMP = `
local lower, class, last = {}, {}, nil
for cp = 1, 0x10FFFF do
  if cp < 0xD800 or cp > 0xDFFF then
    local c = vim.fn.nr2char(cp, 1)
    if cp <= 0x1FFFF then
      local l = vim.fn.tolower(c)
      if l ~= c then
        lower[#lower + 1] = cp .. " " .. vim.fn.char2nr(l, 1)
      end
    end
    local k = vim.fn.charclass(c)
    if k ~= last then
      class[#class + 1] = cp .. " " .. k
      last = k
    end
  end
end
io.stdout:write(table.concat(lower, "\\n"), "\\n\\n", table.concat(class, "\\n"), "\\n")
`;

const hex = (n) => `0x${n.toString(16).toUpperCase()}`;

/** Pairs [code point, lowered code point], sorted, compressed into runs of equal delta and step 1 or 2. */
function runs(pairs) {
  const out = [];
  for (const [cp, lo] of pairs) {
    const delta = lo - cp;
    const last = out.at(-1);
    if (last && last.delta === delta) {
      const step = cp - last.last;
      if ((last.first === last.last && (step === 1 || step === 2)) || step === last.step) {
        last.step = step;
        last.last = cp;
        continue;
      }
    }
    out.push({ first: cp, last: cp, step: 1, delta });
  }
  return out;
}

const [lower, classes] = nvimLua(DUMP)
  .replaceAll('\r', '')
  .trim()
  .split('\n\n')
  .map((part) => part.split('\n').map((line) => line.split(' ').map(Number)));

console.log('LOWER');
for (const r of runs(lower)) console.log(`  { ${hex(r.first)}, ${hex(r.last)}, ${r.step}, ${r.delta} },`);
console.log('CLASS');
let row = ' ';
for (const [cp, k] of classes) {
  const item = ` ${hex(cp)}, ${k >= 0x100 ? hex(k) : k},`;
  if (row.length + item.length > 98) {
    console.log(row);
    row = ' ';
  }
  row += item;
}
console.log(row);
