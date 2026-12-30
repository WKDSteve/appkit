// The colours of the time entries (time-colours.css): every category and type of the engine has one, each comes from the
// palette alone, and each can be told from the surfaces in both themes. The values are computed from tokens.css, because
// the tests of the kit run in jsdom, which has no colours.
import { describe, expect, it } from 'vitest';
import tokens from './tokens.css?raw';
import css from './time-colours.css?raw';
import golden from './time-categories.golden.json';
import pkg from '../package.json';

type Triple = readonly [number, number, number];
type Theme = 'light' | 'dark';
const themes: readonly Theme[] = ['light', 'dark'];

const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The variables of the file: name (without `--`) to value. */
const variables = new Map([...plain.matchAll(/^\s*--(time-(?!color:)[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1]!, m[2]!.trim()]));

/** The classes of the file: name (without the dot) to the variable its `--time-color` takes. */
const classes = new Map(
  [...plain.matchAll(/([^{}]+)\{\s*--time-color:\s*var\(--([\w-]+)\);\s*\}/g)].flatMap((m) =>
    m[1]!.split(',').map((selector): [string, string] => [selector.trim().replace(/^\./, ''), m[2]!]),
  ),
);

const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** The colour of a token of the kit as linear sRGB; a token that is another one (`--chart-1`) is followed. */
function token(name: string, theme: Theme): Triple {
  const value = new RegExp(`--${name}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim();
  if (value === undefined) throw new Error(`tokens.css has no --${name}`);
  const other = /^var\(--([\w-]+)\)$/.exec(value);
  if (other) return token(other[1]!, theme);
  const pair = /^light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)$/i.exec(value);
  if (!pair) throw new Error(`--${name} is not a light-dark() of two hex colours: ${value}`);
  const hex = pair[theme === 'light' ? 1 : 2]!;
  return [1, 3, 5].map((i) => linear(Number.parseInt(hex.slice(i, i + 2), 16) / 255)) as unknown as Triple;
}

function toLab([r, g, b]: Triple): Triple {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromLab([L, a, b]: Triple): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const cut = (v: number): number => Math.min(1, Math.max(0, v));
  return [
    cut(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    cut(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    cut(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** The colour halfway between two, the short way round the hues: `color-mix(in oklch, a, b)`. */
function between(x: Triple, y: Triple): Triple {
  const [p, q] = [toLab(x), toLab(y)];
  const hue = Math.atan2(p[2], p[1]);
  let turn = Math.atan2(q[2], q[1]) - hue;
  if (turn > Math.PI) turn -= 2 * Math.PI;
  if (turn < -Math.PI) turn += 2 * Math.PI;
  const chroma = (Math.hypot(p[1], p[2]) + Math.hypot(q[1], q[2])) / 2;
  return fromLab([(p[0] + q[0]) / 2, chroma * Math.cos(hue + turn / 2), chroma * Math.sin(hue + turn / 2)]);
}

const ONE = /^var\(--(chart-[1-6]|tertiary|warn)\)$/;
const MIX = /^color-mix\(in oklch, var\(--(chart-[1-6])\), var\(--(chart-[1-6])\)\)$/;

/** The colour of a variable of the file; one that is not made of the palette alone throws. */
function colour(name: string, theme: Theme): Triple {
  const value = variables.get(name);
  if (value === undefined) throw new Error(`time-colours.css has no --${name}`);
  const one = ONE.exec(value);
  if (one) return token(one[1]!, theme);
  const mix = MIX.exec(value);
  if (mix) return between(token(mix[1]!, theme), token(mix[2]!, theme));
  throw new Error(`--${name} is not a colour of the palette: ${value}`);
}

const luminance = ([r, g, b]: Triple): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function contrast(a: Triple, b: Triple): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function distance(a: Triple, b: Triple): number {
  const [x, y] = [toLab(a), toLab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

const outside = Object.entries(golden.category_of)
  .filter(([, category]) => category === null)
  .map(([type]) => type);
const places = Array.from({ length: golden.colour_places }, (_, i) => `place-${i + 1}`);

/** Every colour two entries can differ by: the categories, the types outside of them and the private study time. */
const kinds = [...golden.categories, ...outside, 'study'];

describe('the colours of the time entries', () => {
  it('there is a variable and a class for every category of the engine and every type outside of them', () => {
    for (const name of [...kinds, ...places]) {
      expect(variables.has(`time-${name}`), `--time-${name}`).toBe(true);
      expect(classes.get(`tc-${name}`), `.tc-${name}`).toBe(`time-${name}`);
    }
  });

  it('every type of the engine leads to one of them', () => {
    for (const [type, category] of Object.entries(golden.category_of)) {
      expect(classes.has(`tc-${category ?? type}`), type).toBe(true);
    }
  });

  it('there is nothing else in the file', () => {
    expect([...variables.keys()].sort()).toEqual([...kinds, ...places, 'open'].map((x) => `time-${x}`).sort());
    expect([...classes.keys()].sort()).toEqual([...kinds, ...places, 'own', 'unknown'].map((x) => `tc-${x}`).sort());
    expect(classes.get('tc-own')).toBe('muted');
    expect(classes.get('tc-unknown')).toBe('muted');
  });

  for (const theme of themes) {
    it(`each is made of the palette and has at least 3:1 on the page and on both surfaces, ${theme}`, () => {
      for (const name of variables.keys()) {
        for (const under of ['bg', 'surface', 'surface-2']) {
          expect(contrast(colour(name, theme), token(under, theme)), `--${name} on --${under}`).toBeGreaterThanOrEqual(3);
        }
      }
    });

    it(`the categories and types are apart, and so are the places, ${theme}`, () => {
      for (const row of [kinds, places]) {
        row.forEach((a, i) => {
          for (const b of row.slice(i + 1)) {
            const d = distance(colour(`time-${a}`, theme), colour(`time-${b}`, theme));
            expect(d, `--time-${a} and --time-${b}`).toBeGreaterThan(0.03);
          }
        });
      }
    });
  }

  it('is a file of its own that an app can load by its path', () => {
    expect(pkg.exports['./time-colours.css']).toBe('./src/time-colours.css');
    expect(plain).not.toContain('@import');
  });
});
