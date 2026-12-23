// Ask the nvim on PATH every case of test/shim-parity.lua and keep its answers in test/shim-parity.golden.txt.
//
//   node tools/shim-golden.mjs        (from web-kit/; after a new case, or for a new Neovim)

import { writeFileSync } from 'node:fs';
import { nvimParity, nvimVersion } from '../test/nvim.mjs';
import { GOLDEN, goldenText, parseCases } from '../test/shim-parity.mjs';

const version = nvimVersion();
if (!version) throw new Error('no nvim on PATH');
const cases = parseCases(nvimParity());
writeFileSync(GOLDEN, goldenText(version, cases));
console.log(`${cases.size} cases of ${version}`);
