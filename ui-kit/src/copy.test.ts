import { describe, expect, it } from 'vitest';
import { MAX_SOURCE } from './markdown-links';
import { COPY_FORMATS, copyPayload, isCopyFormat, markdownHtml, plainLinks, writeCopy, type ClipboardItemMaker } from './copy';

describe('plainLinks (the rules of plain_lines in markdown.nvim)', () => {
  it('writes a link out as text (target)', () => {
    expect(plainLinks('See [the guide](https://example.com/guide.htm) now')).toBe('See the guide (https://example.com/guide.htm) now');
  });
  it('keeps only the target when the text is empty or the target itself', () => {
    expect(plainLinks('[](https://a.example)')).toBe('https://a.example');
    expect(plainLinks('[https://a.example](https://a.example)')).toBe('https://a.example');
    expect(plainLinks('[<https://a.example>](https://a.example)')).toBe('https://a.example');
    expect(plainLinks('[  ](https://a.example)')).toBe('https://a.example');
  });
  it('takes a target in angle brackets without them', () => {
    expect(plainLinks('[Doc](<https://a.example/a b>)')).toBe('Doc (https://a.example/a b)');
    expect(plainLinks('[https://a.example](<https://a.example>)')).toBe('https://a.example');
  });
  it('writes an image out the same way', () => {
    expect(plainLinks('![Plan](assets/plan.png)')).toBe('Plan (assets/plan.png)');
    expect(plainLinks('![](assets/plan.png)')).toBe('assets/plan.png');
  });
  it('takes the brackets off an autolink', () => {
    expect(plainLinks('Mail <https://a.example/x?y=1> please')).toBe('Mail https://a.example/x?y=1 please');
    expect(plainLinks('<http://a.example>')).toBe('http://a.example');
  });
  it('leaves a link with an empty target, and text that is no link', () => {
    expect(plainLinks('[x]() and [y] (z) and <b>')).toBe('[x]() and [y] (z) and <b>');
  });
  it('takes a bracket before a link as no part of it, keeps parentheses in a target, drops a title, leaves code', () => {
    expect(
      plainLinks('See [Ticket 123] and [docs](https://x.org/a), [Foo](https://w.org/wiki/Foo_(bar)), [t](https://y.org "Title") `[c](https://z.org)`'),
    ).toBe('See [Ticket 123] and docs (https://x.org/a), Foo (https://w.org/wiki/Foo_(bar)), t (https://y.org) `[c](https://z.org)`');
  });
  it('writes out every link of a line and of every line', () => {
    expect(plainLinks('[a](https://a.example) and [b](https://b.example)\n- [c](https://c.example)')).toBe(
      'a (https://a.example) and b (https://b.example)\n- c (https://c.example)',
    );
  });
  it('leaves fenced code blocks of backticks and tildes alone', () => {
    const text = ['before [a](https://a.example)', '```md', '[b](https://b.example) <https://c.example>', '```', '~~~', '[d](https://d.example)', '~~~', 'after [e](https://e.example)'].join('\n');
    expect(plainLinks(text)).toBe(
      ['before a (https://a.example)', '```md', '[b](https://b.example) <https://c.example>', '```', '~~~', '[d](https://d.example)', '~~~', 'after e (https://e.example)'].join('\n'),
    );
  });
  it('keeps the line ends, CRLF too', () => {
    expect(plainLinks('[a](https://a.example)\r\nx\r\n')).toBe('a (https://a.example)\r\nx\r\n');
  });
});

describe('markdownHtml', () => {
  it('draws links, emphasis, code and breaks', () => {
    expect(markdownHtml('A [doc](https://a.example/d) **b** *c* ~~d~~ `e`')).toBe(
      '<p>A <a href="https://a.example/d">doc</a> <strong>b</strong> <em>c</em> <del>d</del> <code>e</code></p>',
    );
  });
  it('draws headings, lists (nested, numbered from where they start), quotes and rules', () => {
    expect(markdownHtml('# T\n\n- a\n  - b\n- c\n\n3. x\n4. y\n\n> q\n\n---')).toBe(
      '<h1>T</h1><ul><li>a<ul><li>b</li></ul></li><li>c</li></ul><ol start="3"><li>x</li><li>y</li></ol><blockquote><p>q</p></blockquote><hr>',
    );
  });
  it('draws a table and a code block', () => {
    expect(markdownHtml('| a | b |\n|---|---|\n| 1 | [x](https://x.example) |\n\n```js\nlet a = 1 < 2;\n```')).toBe(
      '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td><a href="https://x.example/">x</a></td></tr></tbody></table><pre><code>let a = 1 &lt; 2;</code></pre>',
    );
  });
  it('keeps HTML of the text as text and gives no link an address that is not safe', () => {
    expect(markdownHtml('<img src=x onerror=alert(1)> [x](javascript:alert(1)) [y](rel/path.md) "q"')).toBe(
      '<p>&lt;img src=x onerror=alert(1)&gt; [x](javascript:alert(1)) y &quot;q&quot;</p>',
    );
  });
  it('escapes a quote in an address', () => {
    expect(markdownHtml('[x](https://a.example/?q=%22)')).toContain('href="https://a.example/?q=%22"');
  });
  it('gives an image its description', () => {
    expect(markdownHtml('![A plan](assets/plan.png)')).toBe('<p>A plan</p>');
  });
  it('reads a text over MAX_SOURCE too: paragraphs, lists and links, not one code block', () => {
    const block = '# T\n\nA [doc](https://a.example/d) **b**\n\n- x\n- y\n\n';
    const text = block.repeat(Math.ceil(MAX_SOURCE / block.length) + 1);
    expect(text.length).toBeGreaterThan(MAX_SOURCE);
    const html = markdownHtml(text);
    expect(html.startsWith('<h1>T</h1><p>A <a href="https://a.example/d">doc</a> <strong>b</strong></p><ul>')).toBe(true);
    expect(html).not.toContain('<pre>');
  });
});

describe('copyPayload', () => {
  const text = 'See [doc](https://a.example)';
  it('html: the HTML with the Markdown as text beside it', () => {
    expect(copyPayload(text, 'html')).toEqual({ text, html: '<p>See <a href="https://a.example/">doc</a></p>' });
  });
  it('plain: the links written out, no HTML', () => {
    expect(copyPayload(text, 'plain')).toEqual({ text: 'See doc (https://a.example)', html: null });
  });
  it('raw: as it is', () => {
    expect(copyPayload(text, 'raw')).toEqual({ text, html: null });
  });
  it('knows its formats', () => {
    expect(COPY_FORMATS).toEqual(['html', 'plain', 'raw']);
    expect(COPY_FORMATS.every(isCopyFormat)).toBe(true);
    expect(isCopyFormat('rich')).toBe(false);
    expect(isCopyFormat(null)).toBe(false);
  });
});

describe('writeCopy', () => {
  class FakeItem {
    constructor(readonly items: Record<string, Blob>) {}
  }
  const Item = FakeItem as unknown as ClipboardItemMaker;
  const board = (opts: { write?: boolean; refuseWrite?: boolean; refuseText?: boolean } = {}) => {
    const seen: { text: string[]; items: FakeItem[] } = { text: [], items: [] };
    const clipboard = {
      writeText: async (s: string) => {
        if (opts.refuseText) throw new Error('denied');
        seen.text.push(s);
      },
      ...(opts.write === false
        ? {}
        : {
            write: async (items: ClipboardItems) => {
              if (opts.refuseWrite) throw new Error('denied');
              seen.items.push(...(items as unknown as FakeItem[]));
            },
          }),
    };
    return { clipboard, seen };
  };

  it('puts the HTML and the text into one item', async () => {
    const { clipboard, seen } = board();
    expect(await writeCopy(clipboard, { text: 'md', html: '<p>md</p>' }, Item)).toBe('copied');
    expect(seen.text).toEqual([]);
    const [item] = seen.items;
    expect(await item?.items['text/html']?.text()).toBe('<p>md</p>');
    expect(await item?.items['text/plain']?.text()).toBe('md');
    expect(item?.items['text/html']?.type).toBe('text/html');
  });
  it('writes a text without HTML as text', async () => {
    const { clipboard, seen } = board();
    expect(await writeCopy(clipboard, { text: 'a (b)', html: null }, Item)).toBe('copied');
    expect(seen).toEqual({ text: ['a (b)'], items: [] });
  });
  it('falls back to the text without ClipboardItem or write, and says so', async () => {
    const noItem = board();
    expect(await writeCopy(noItem.clipboard, { text: 'md', html: '<p>md</p>' }, undefined)).toBe('text');
    expect(noItem.seen.text).toEqual(['md']);
    const noWrite = board({ write: false });
    expect(await writeCopy(noWrite.clipboard, { text: 'md', html: '<p>md</p>' }, Item)).toBe('text');
    expect(noWrite.seen.text).toEqual(['md']);
  });
  it('falls back to the text when the browser refuses the HTML', async () => {
    const { clipboard, seen } = board({ refuseWrite: true });
    expect(await writeCopy(clipboard, { text: 'md', html: '<p>md</p>' }, Item)).toBe('text');
    expect(seen.text).toEqual(['md']);
  });
  it('fails without a clipboard or when it refuses', async () => {
    expect(await writeCopy(undefined, { text: 'md', html: null }, Item)).toBe('failed');
    expect(await writeCopy(board({ refuseText: true }).clipboard, { text: 'md', html: null }, Item)).toBe('failed');
    expect(await writeCopy(board({ refuseText: true, refuseWrite: true }).clipboard, { text: 'md', html: '<p>md</p>' }, Item)).toBe('failed');
  });
});
