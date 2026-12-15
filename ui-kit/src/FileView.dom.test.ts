// @vitest-environment jsdom
// The file view in the DOM: CodeView sets every run as text in a `tok-` span (a `<script>` in a file stays text), the
// numbers of the lines come from CSS; CsvTable switches between the table and the raw text; FileView picks the view by
// the kind of the file and uses only a safe URL; the markdown reader colours a fence only when the app gives it the
// highlighter. axe finds nothing in both themes.
import axe from 'axe-core';
import { createRawSnippet, flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Blocks from './Blocks.svelte';
import CodeView from './CodeView.svelte';
import CsvTable from './CsvTable.svelte';
import FileView from './FileView.svelte';
import { fileViewLabels } from './files';
import { highlight } from './highlight';
import { kitTexts, lookup } from './i18n';
import { parseMarkdown } from './markdown';

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
});

const labels = fileViewLabels((key) => lookup(kitTexts.en, key));

// `any`: the props of any of the four components (a `Record<string, unknown>` takes none of them).
function show<P extends Record<string, any>>(component: Component<P>, props: P): HTMLElement {
  app = mount(component, { target: document.body, props });
  flushSync();
  return document.body;
}

async function violations(theme: 'light' | 'dark'): Promise<string[]> {
  document.documentElement.setAttribute('data-theme', theme);
  const result = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

describe('CodeView', () => {
  it('draws the runs as tok- spans, one line per line, the text whole', () => {
    const text = '{"a": 1,\n "b": true}\n';
    const body = show(CodeView, { text, lang: 'json', label: 'x.json' });
    const code = body.querySelector('pre.code-view code')!;
    expect(code.textContent).toBe('{"a": 1,\n "b": true}');
    expect(body.querySelectorAll('.line')).toHaveLength(2);
    expect(body.querySelector('.tok-key')?.textContent).toBe('"a"');
    expect(body.querySelector('.tok-number')?.textContent).toBe('1');
    expect(body.querySelector('.tok-literal')?.textContent).toBe('true');
    expect(body.querySelector('pre')?.getAttribute('aria-label')).toBe('x.json');
    expect(body.querySelector('pre')?.getAttribute('tabindex')).toBe('0');
  });

  it('a <script> in the text stays text', () => {
    const body = show(CodeView, { text: '<script>window.hit = 1</script>\n<img src=x onerror=alert(1)>', lang: 'log' });
    expect(body.querySelector('script')).toBeNull();
    expect(body.querySelector('img')).toBeNull();
    expect(body.querySelector('code')?.textContent).toContain('<script>window.hit = 1</script>');
  });

  it('shows a hidden character as its code', () => {
    const body = show(CodeView, { text: 'a\u200bb', lang: 'plaintext' });
    expect(body.querySelector('code')?.textContent).toBe('a⟦U+200B⟧b');
  });

  it('numbers the lines only on request, and not in the text', () => {
    let body = show(CodeView, { text: 'a\nb', lineNumbers: true });
    expect(body.querySelector('pre')?.classList.contains('numbered')).toBe(true);
    expect(body.querySelector('code')?.textContent).toBe('a\nb');
    unmount(app!);
    app = undefined;
    document.body.innerHTML = '';
    body = show(CodeView, { text: 'a\nb' });
    expect(body.querySelector('pre')?.classList.contains('numbered')).toBe(false);
  });

  it('takes runs the app made itself', () => {
    const body = show(CodeView, { text: 'ignored', runs: [[{ text: 'x', cls: 'warn' }, { text: 'y' }]] });
    expect(body.querySelector('.tok-warn')?.textContent).toBe('x');
    expect(body.querySelector('code')?.textContent).toBe('xy');
  });
});

describe('CsvTable', () => {
  const csvLabels = { name: 'data.csv', raw: 'Raw text', table: 'Table', hint: 'Switch', moreRows: 'Only {n} rows.', moreColumns: 'Only {n} columns.' };

  it('shows the first row as the head and the cells as text, numbers to the right', () => {
    const body = show(CsvTable, { text: 'name,n\n"<b>x</b>",3\nshort\n', labels: csvLabels });
    expect([...body.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['name', 'n']);
    expect(body.querySelector('b')).toBeNull();
    const cells = [...body.querySelectorAll('tbody td')].map((td) => td.textContent);
    expect(cells).toEqual(['<b>x</b>', '3', 'short', '']);
    expect(body.querySelector('tbody td.num')?.textContent).toBe('3');
    expect(body.querySelector('[role="region"]')?.getAttribute('aria-label')).toBe('data.csv');
  });

  it('switches to the raw text and back', () => {
    const body = show(CsvTable, { text: 'a,b\n1,2\n', labels: csvLabels });
    const button = body.querySelector<HTMLButtonElement>('button')!;
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.textContent).toBe('Raw text');
    button.click();
    flushSync();
    expect(body.querySelector('table')).toBeNull();
    expect(body.querySelector('pre code')?.textContent).toBe('a,b\n1,2');
    expect(body.querySelector('.tok-punct')?.textContent).toBe(',');
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.textContent).toBe('Table');
    button.click();
    flushSync();
    expect(body.querySelector('table')).not.toBeNull();
  });

  it('says when columns were left out', () => {
    const body = show(CsvTable, { text: `${'c,'.repeat(150)}c\n`, labels: csvLabels });
    expect(body.querySelectorAll('th')).toHaveLength(100);
    expect([...body.querySelectorAll('.csv-more')].map((p) => p.textContent)).toEqual(['Only 100 columns.']);
  });

  it('says when rows were left out', () => {
    const body = show(CsvTable, { text: 'h\n1\n2\n3\n', labels: csvLabels, maxRows: 3 });
    expect(body.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(body.querySelector('.csv-more')?.textContent).toBe('Only 2 rows.');
  });
});

describe('FileView', () => {
  it('a picture through an <img> with the name as its description', () => {
    const body = show(FileView, { name: 'dir/pic.png', url: '/f?p=pic.png', labels });
    const img = body.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/f?p=pic.png');
    expect(img.getAttribute('alt')).toBe('pic.png');
  });

  it('an SVG only as the background of a role=img, never an <img> the browser offers to open on its own', () => {
    const body = show(FileView, { name: 'dir/pic.svg', url: 'blob:http://localhost/9a8b', labels });
    expect(body.querySelector('img')).toBeNull();
    const picture = body.querySelector<HTMLElement>('[role="img"]')!;
    expect(picture.getAttribute('aria-label')).toBe('pic.svg');
    expect(picture.style.backgroundImage).toBe('url("blob:http://localhost/9a8b")');
    expect(body.querySelector('[src], a[href^="blob:"]')).toBeNull();
  });

  it('a picture with an unsafe URL is not drawn', () => {
    const body = show(FileView, { name: 'pic.svg', url: 'javascript:alert(1)', labels });
    expect(body.querySelector('img')).toBeNull();
    expect(body.textContent).toContain(labels.noPreview);
  });

  it.each(['plan.html', 'paper.pdf'])('%s only as a link into a new tab', (name) => {
    const body = show(FileView, { name, url: `/f?p=${name}`, text: '<script>x</script>', labels });
    const a = body.querySelector('a')!;
    expect(a.getAttribute('href')).toBe(`/f?p=${name}`);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.textContent).toBe(`Open ${name} in a new tab`);
    expect(body.querySelector('iframe, object, embed, pre')).toBeNull();
  });

  it('a javascript: link is not drawn', () => {
    const body = show(FileView, { name: 'x.html', url: 'javascript:alert(1)', labels });
    expect(body.querySelector('a')).toBeNull();
  });

  it('a CSV as a table, a TSV split at tabs', () => {
    let body = show(FileView, { name: 'a.csv', text: 'x,y\n1,2\n', labels });
    expect(body.querySelectorAll('th')).toHaveLength(2);
    unmount(app!);
    app = undefined;
    document.body.innerHTML = '';
    body = show(FileView, { name: 'a.tsv', text: 'x\ty,z\n', labels });
    expect([...body.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['x', 'y,z']);
  });

  it('JSON coloured, with line numbers, and the note when the text was cut', () => {
    const body = show(FileView, { name: 'a.json', text: '{"k": 1}', truncated: true, labels });
    expect(body.querySelector('.tok-key')?.textContent).toBe('"k"');
    expect(body.querySelector('pre')?.classList.contains('numbered')).toBe(true);
    expect(body.textContent).toContain('Only the first 512 kB of the file are shown.');
  });

  it('markdown through the snippet of the app, else as text', () => {
    const markdown = createRawSnippet((text: () => string) => ({ render: () => `<article>${text().length}</article>` }));
    let body = show(FileView, { name: 'r.md', text: '# Hi', markdown, labels });
    expect(body.querySelector('article')?.textContent).toBe('4');
    unmount(app!);
    app = undefined;
    document.body.innerHTML = '';
    body = show(FileView, { name: 'r.md', text: '# Hi', labels });
    expect(body.querySelector('pre code')?.textContent).toBe('# Hi');
  });

  it('a text not yet read says so', () => {
    const body = show(FileView, { name: 'a.log', labels });
    expect(body.querySelector('[role="status"]')?.textContent).toBe(labels.loading);
  });

  it('another kind: no preview, and "show in folder" when the app can', () => {
    const onreveal = vi.fn();
    const body = show(FileView, { name: 'a.zip', onreveal, labels });
    expect(body.textContent).toContain(labels.noPreview);
    body.querySelector<HTMLButtonElement>('button')!.click();
    expect(onreveal).toHaveBeenCalledOnce();
  });

  it.each([
    ['json', { name: 'a.json', text: '{"k": [1, true]}\n' }],
    ['csv', { name: 'a.csv', text: 'x,y\n1,2\n' }],
    ['image', { name: 'a.png', url: '/a.png' }],
    ['svg', { name: 'a.svg', url: 'blob:http://localhost/1' }],
    ['pdf', { name: 'a.pdf', url: '/a.pdf', onreveal: () => {} }],
    ['other', { name: 'a.zip', onreveal: () => {} }],
  ])('axe finds nothing: %s', async (_kind, props) => {
    show(FileView, { ...props, labels });
    for (const theme of ['light', 'dark'] as const) expect(await violations(theme), theme).toEqual([]);
  });
});

describe('Blocks: the code of a fence', () => {
  const blocks = parseMarkdown('```json\n{"a": null}\n```\n\n- ```lua\n  local x\n  ```\n');

  it('stays plain text without a highlighter', () => {
    const body = show(Blocks, { blocks });
    expect(body.querySelector('[class^="tok-"]')).toBeNull();
    expect(body.querySelector('pre code')?.textContent).toBe('{"a": null}\n');
  });

  it('is coloured by the language of the fence with one, also in a list', async () => {
    const body = show(Blocks, { blocks, highlight });
    const pres = body.querySelectorAll('pre');
    expect(pres[0]?.querySelector('code')?.textContent).toBe('{"a": null}');
    expect(pres[0]?.getAttribute('data-lang')).toBe('json');
    expect(pres[0]?.querySelector('.tok-key')?.textContent).toBe('"a"');
    expect(pres[0]?.querySelector('.tok-literal')?.textContent).toBe('null');
    expect(pres[1]?.querySelector('.tok-keyword')?.textContent).toBe('local');
    for (const theme of ['light', 'dark'] as const) expect(await violations(theme), theme).toEqual([]);
  });
});
