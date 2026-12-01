// The references of the app in a text (`ParseOptions.refs`): a code span, a word of the text and the address of a link
// become a `ref` with the app's route; only whole words; a route that is no fragment is dropped; without `refs` the tree
// is what it was.
import { describe, expect, it } from 'vitest';
import { parseMarkdown, safeExternalRefHref, safeRefHref, type Block, type Inline, type RefWhere } from './markdown';

const KNOWN: Record<string, string> = {
  'ALL/form-x': '#task=ALL/form-x',
  'ABC-12': '#view=reports&rule=ABC-12',
  '../x.md': '#view=reports&report=ALL/x',
};

function refs(raw: string, where: RefWhere): { kind: string; href: string } | null {
  const href = KNOWN[raw];
  return href ? { kind: where === 'link' ? 'report' : raw.includes('/') ? 'task' : 'rule', href } : null;
}

/** The inlines of the first paragraph. */
function para(source: string, options = { refs }): Inline[] {
  const block = parseMarkdown(source, options)[0] as Extract<Block, { t: 'p' }>;
  return block.children;
}

describe('references of the app', () => {
  it('turns a code span into a ref that keeps the code', () => {
    expect(para('see `ALL/form-x` now')).toEqual([
      { t: 'text', text: 'see ' },
      { t: 'ref', kind: 'task', href: '#task=ALL/form-x', children: [{ t: 'code', text: 'ALL/form-x' }] },
      { t: 'text', text: ' now' },
    ]);
  });

  it('turns a whole word of the text into a ref, without the signs of the sentence around it', () => {
    expect(para('Rule (ABC-12), then.')).toEqual([
      { t: 'text', text: 'Rule (' },
      { t: 'ref', kind: 'rule', href: '#view=reports&rule=ABC-12', children: [{ t: 'text', text: 'ABC-12' }] },
      { t: 'text', text: '), then.' },
    ]);
  });

  it('takes only whole words: a known id inside a longer word stays text', () => {
    expect(para('ABC-123 and xABC-12 and ALL/form-xy')).toEqual([{ t: 'text', text: 'ABC-123 and xABC-12 and ALL/form-xy' }]);
  });

  it('turns a relative link the app knows into a ref with the text of the link', () => {
    expect(para('[the other report](../x.md)')).toEqual([
      { t: 'ref', kind: 'report', href: '#view=reports&report=ALL/x', children: [{ t: 'text', text: 'the other report' }] },
    ]);
  });

  it('asks nothing inside a link: a link is one way, not two', () => {
    expect(para('[`ABC-12`](https://example.org)')).toEqual([
      { t: 'link', href: 'https://example.org/', host: 'example.org', children: [{ t: 'code', text: 'ABC-12' }] },
    ]);
  });

  it('finds refs in emphasis, headings, lists and tables', () => {
    const blocks = parseMarkdown('# About `ABC-12`\n\n- *ALL/form-x*\n\n| a |\n| - |\n| ABC-12 |\n', { refs });
    const kinds: string[] = [];
    const walk = (items: Inline[]): void => {
      for (const i of items) {
        if (i.t === 'ref') kinds.push(i.href);
        if ('children' in i) walk(i.children);
      }
    };
    const blockWalk = (bs: Block[]): void => {
      for (const b of bs) {
        if (b.t === 'p' || b.t === 'h') walk(b.children);
        if (b.t === 'list') b.items.forEach(blockWalk);
        if (b.t === 'table') b.rows.forEach((r) => r.forEach(walk));
      }
    };
    blockWalk(blocks);
    expect(kinds).toEqual(['#view=reports&rule=ABC-12', '#task=ALL/form-x', '#view=reports&rule=ABC-12']);
  });

  it('drops a target whose route is no fragment of this page: no way out of the app', () => {
    for (const href of ['javascript:alert(1)', 'https://example.org', '//evil.example', 'x', '#a b', '#a\u0000', '', ' #a']) {
      const tree = para('`ABC-12`', { refs: () => ({ kind: 'rule', href }) });
      expect(tree, href).toEqual([{ t: 'code', text: 'ABC-12' }]);
      expect(safeRefHref(href), href).toBeNull();
    }
    expect(safeRefHref('#task=ALL/x')).toBe('#task=ALL/x');
    expect(safeRefHref('#' + 'a'.repeat(5000))).toBeNull();
  });

  it('asks a link address as a person reads it: letters beyond ASCII and blanks decoded', () => {
    const asked: string[] = [];
    const record = (raw: string, where: RefWhere) => {
      if (where === 'link') asked.push(raw);
      return raw === 'Übersicht.md' || raw === 'a b.md' ? { kind: 'report', href: '#r' } : null;
    };
    expect(para('[x](Übersicht.md)', { refs: record })[0]).toMatchObject({ t: 'ref', href: '#r' });
    expect(para('[x](a%20b.md)', { refs: record })[0]).toMatchObject({ t: 'ref', href: '#r' });
    expect(para('[x](<a b.md>)', { refs: record })[0]).toMatchObject({ t: 'ref', href: '#r' });
    expect(asked).toEqual(['Übersicht.md', 'a b.md', 'a b.md']);
  });

  it('parts a list or an option into words: each known id of it is a ref, nothing of the text is lost', () => {
    const tree = para('blocked_by=[ALL/form-x,ABC-12]; done');
    expect(tree).toEqual([
      { t: 'text', text: 'blocked_by=[' },
      { t: 'ref', kind: 'task', href: '#task=ALL/form-x', children: [{ t: 'text', text: 'ALL/form-x' }] },
      { t: 'text', text: ',' },
      { t: 'ref', kind: 'rule', href: '#view=reports&rule=ABC-12', children: [{ t: 'text', text: 'ABC-12' }] },
      { t: 'text', text: ']; done' },
    ]);
  });

  it('makes the known words of a code span refs and keeps the rest as code', () => {
    expect(para('run `tasks done ALL/form-x --commits=ABC-12`')).toEqual([
      { t: 'text', text: 'run ' },
      { t: 'code', text: 'tasks done ' },
      { t: 'ref', kind: 'task', href: '#task=ALL/form-x', children: [{ t: 'code', text: 'ALL/form-x' }] },
      { t: 'code', text: ' --commits=' },
      { t: 'ref', kind: 'rule', href: '#view=reports&rule=ABC-12', children: [{ t: 'code', text: 'ABC-12' }] },
    ]);
  });

  it('changes nothing without refs, and nothing for what the app does not know', () => {
    const source = 'see `ALL/form-x` and ABC-12 and [r](../x.md)';
    const plain = parseMarkdown(source);
    expect(parseMarkdown(source, {})).toEqual(plain);
    expect(parseMarkdown(source, { refs: () => null })).toEqual(plain);
    expect(JSON.stringify(plain)).not.toContain('"ref"');
  });
});

describe('references outside the app', () => {
  const commit = 'https://github.com/octo-org/tasks.nvim/commit/abcdef1';
  const external = (href: string) => () => ({ kind: 'commit', href, external: true });

  it('keeps an https address the app marks external, as a word, a code span and a link', () => {
    const word = (raw: string) => (raw === 'tasks.nvim@abcdef1' ? external(commit)() : null);
    expect(para('Landed in tasks.nvim@abcdef1.', { refs: word })).toEqual([
      { t: 'text', text: 'Landed in ' },
      { t: 'ref', kind: 'commit', href: commit, external: true, children: [{ t: 'text', text: 'tasks.nvim@abcdef1' }] },
      { t: 'text', text: '.' },
    ]);
    expect(para('`tasks.nvim@abcdef1`', { refs: external(commit) })).toEqual([
      { t: 'ref', kind: 'commit', href: commit, external: true, children: [{ t: 'code', text: 'tasks.nvim@abcdef1' }] },
    ]);
    const link = (_raw: string, where: RefWhere) => (where === 'link' ? external(commit)() : null);
    expect(para('[it](x)', { refs: link })).toEqual([
      { t: 'ref', kind: 'commit', href: commit, external: true, children: [{ t: 'text', text: 'it' }] },
    ]);
  });

  it('drops an external target that is no https address of a host, or carries a user', () => {
    for (const href of [
      'http://github.com/x',
      'javascript:alert(1)',
      '#task=ALL/x',
      '//github.com/x',
      'https://',
      'https://user:pw@github.com/x',
      'https://user@github.com/x',
      'https://github.com/a b',
      'https://github.com/a' + String.fromCharCode(0),
      'https://' + 'a'.repeat(3000),
      '',
    ]) {
      expect(para('`ABC-12`', { refs: external(href) }), href).toEqual([{ t: 'code', text: 'ABC-12' }]);
      expect(safeExternalRefHref(href), href).toBeNull();
    }
    expect(safeExternalRefHref(commit)).toBe(commit);
  });

  it('never takes an address outside the app that is not marked external', () => {
    expect(para('`ABC-12`', { refs: () => ({ kind: 'commit', href: commit }) })).toEqual([
      { t: 'code', text: 'ABC-12' },
    ]);
    expect(para('`ABC-12`', { refs: () => ({ kind: 'rule', href: '#rule=ABC-12', external: false }) })).toEqual([
      { t: 'ref', kind: 'rule', href: '#rule=ABC-12', children: [{ t: 'code', text: 'ABC-12' }] },
    ]);
  });
});
