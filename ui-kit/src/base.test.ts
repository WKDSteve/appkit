import { describe, expect, it } from 'vitest';
import base from './base.css?raw';
import clearSelect from './ClearSelect.svelte?raw';
import docsDialog from './DocsDialog.svelte?raw';
import palette from './Palette.svelte?raw';
import { TOKEN_CLASSES } from './highlight';
import shell from './shell.css?raw';
import tokens from './tokens.css?raw';
import versionsPanel from './VersionsPanel.svelte?raw';

// A field is never smaller than 16 px: the rule for input, select and textarea comes after the one that
// lets them inherit the size of the text, and it names the three of them.
describe('base.css: the size of a field', () => {
  it('sets at least 1rem for input, select and textarea, after the inherit rule', () => {
    const inherit = base.indexOf('font: inherit;');
    const rule = base.search(/input,\s*select,\s*textarea\s*\{[^}]*font-size:\s*max\(1rem,/);
    expect(inherit).toBeGreaterThan(-1);
    expect(rule).toBeGreaterThan(inherit);
  });

  it('lets textarea inherit the font of the page like the other fields', () => {
    expect(base).toMatch(/button,\s*input,\s*select,\s*textarea\s*\{[^}]*font:\s*inherit;/);
  });

  it('balances the headings and gives compared numbers one width', () => {
    expect(base).toMatch(/h1,\s*h2,\s*h3\s*\{[^}]*text-wrap:\s*balance;/);
    expect(base).toMatch(/table,\s*\.num,\s*\.count\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/);
  });
});

// A component that sets its own `font: inherit` on a field must size it again, or the field falls back to the size
// of the text (14 px) and iOS Safari zooms into the page when it takes the focus.
describe('components with their own field style', () => {
  for (const [name, source] of [
    ['Palette', palette],
    ['DocsDialog', docsDialog],
  ] as const) {
    it(`${name} keeps its input at 1rem or more, after the inherit`, () => {
      const rule = /\n {2}input \{([^}]*)\}/.exec(source);
      expect(rule).not.toBeNull();
      const body = rule?.[1] ?? '';
      expect(body).toMatch(/font-size:\s*max\(1rem,\s*var\(--font-size\)\)/);
      expect(body.indexOf('font-size')).toBeGreaterThan(body.indexOf('font: inherit'));
    });
  }
});

describe('VersionsPanel: the copy button', () => {
  it('takes its colours from the tokens, never from the browser, and is high enough for a pointer and a finger', () => {
    const body = /\n {2}\.kit-versions-copy \{([^}]*)\}/.exec(versionsPanel)?.[1] ?? '';
    expect(body).toMatch(/(?:^|\s)color:\s*var\(--text\);/);
    expect(body).toMatch(/background:\s*var\(--surface-2\);/);
    expect(body).toMatch(/min-block-size:\s*24px/);
    expect(versionsPanel).toMatch(/@media \(pointer: coarse\) \{\s*\.kit-versions-copy \{[^}]*min-block-size:\s*44px/);
  });
});

// jsdom has no layout: this holds the rule, `browser/parts.browser.cjs` measures the x.
describe('ClearSelect: the x', () => {
  const rule = (selector: string) => new RegExp(String.raw`\n {2}${selector} \{([^}]*)\}`).exec(clearSelect)?.[1] ?? '';

  it('is at least 24 px, and 44 px for a finger', () => {
    expect(rule(String.raw`\.clear-select`)).toMatch(/--clear-size:\s*max\(24px,/);
    expect(rule(String.raw`\.clear`)).toMatch(/\swidth:\s*var\(--clear-size\);\s*height:\s*var\(--clear-size\);/);
    expect(clearSelect).toMatch(/@media \(pointer: coarse\) \{\s*\.clear-select \{\s*--clear-size:\s*44px;/);
  });

  it('has room of its own size beside the words of the select', () => {
    expect(rule(String.raw`\.clear-select > select\.clearable`)).toContain('padding-right: calc(1.4rem + var(--clear-size));');
    expect(rule(String.raw`\.clear`)).toMatch(/\sright:\s*1\.4rem;/);
  });
});

// The cascade as the browser sees it, without a layout: whether a scroll bar shows is measured in
// `browser/parts.browser.cjs`.
describe('base.css: a float never scrolls sideways', () => {
  it('clips across with a rule that is stronger than the one a component writes for its dialog', () => {
    expect(base).toMatch(/\ndialog\.floating\.floating \{\s*overflow-x:\s*clip;\s*\}/);
    // Only across: down the float goes on scrolling.
    expect(base).not.toMatch(/dialog\.floating[^{]*\{[^}]*overflow(?:-y)?:/);
  });
});

// The rule only; how wide the page is in every picture of the movement is measured in `browser/shell.browser.cjs`.
describe('shell.css: the panel on the right slides in', () => {
  it('without being moved to the end, which would make the page wider than the window', () => {
    const frames = /@keyframes kit-shell-from-end \{([\s\S]*?)\n\}/.exec(shell)?.[1] ?? '';
    expect(frames).toMatch(/clip-path:\s*inset\(/);
    expect(frames).not.toMatch(/transform|translate|margin|right|inset-inline/);
    expect(shell).toMatch(/\.kit-shell-aside \{\s*animation: kit-shell-from-end /);
  });
});

describe('base.css: the info button', () => {
  it('is at least 24 px, and 44 px for a finger', () => {
    const rule = /\n\.info \{([^}]*)\}/.exec(base);
    const body = rule?.[1] ?? '';
    expect(body).toMatch(/min-inline-size:\s*24px/);
    expect(body).toMatch(/min-block-size:\s*24px/);
    expect(base).toMatch(
      /@media \(pointer: coarse\) \{\s*\.info \{[^}]*min-inline-size:\s*44px;[^}]*min-block-size:\s*44px/,
    );
  });
});

describe('base.css: the sign-out button', () => {
  const rule = /\n\.sign-out \{([^}]*)\}/.exec(base);
  const body = rule?.[1] ?? '';

  it('is at least 24 px, and 44 px for a finger', () => {
    expect(body).toMatch(/min-inline-size:\s*24px/);
    expect(body).toMatch(/min-block-size:\s*24px/);
    expect(base).toMatch(
      /@media \(pointer: coarse\) \{\s*\.sign-out \{[^}]*min-inline-size:\s*44px;[^}]*min-block-size:\s*44px/,
    );
  });

  it('takes its colours from the tokens, never from the browser', () => {
    expect(body).toMatch(/(?:^|\s)color:\s*var\(--text\);/);
    expect(body).toMatch(/background:\s*var\(--surface-2\);/);
    expect(body).toMatch(/border:\s*1px solid var\(--line\);/);
  });
});

describe('base.css: the runs of a coloured text', () => {
  it('has a rule .tok-<class> with the colour of its token for every class of highlight', () => {
    for (const cls of TOKEN_CLASSES) {
      expect(base, cls).toMatch(new RegExp(String.raw`\.tok-${cls} \{[^}]*color: var\(--tok-${cls}\);`));
      expect(tokens, cls).toMatch(new RegExp(String.raw`--tok-${cls}: light-dark\(`));
    }
  });
});
