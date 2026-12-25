// A link to a recording below `assets/` of the text's own folder is a place in that recording: the reader hands the
// file and the second on, and the page opens its player there. Only with `recordings`, only below `assets/`, only a
// kind of file a player plays; everything else stays what it was (a link the reader refuses is its words).
import { describe, expect, it } from 'vitest';
import { markdownHtml } from './copy';
import { parseMarkdown, type Inline } from './markdown';
import { safeRecordingPlace } from './markdown-links';
import { stampLink } from './video-time';

function inlines(source: string, recordings = true): Inline[] {
  const [block] = parseMarkdown(source, { recordings });
  if (block?.t !== 'p') throw new Error('no paragraph');
  return block.children;
}

describe('a place in a recording, as the reader takes it', () => {
  it('is the file below assets/ and the second of the fragment', () => {
    expect(safeRecordingPlace('assets/videos/weekly.webm#t=312')).toEqual({ file: 'assets/videos/weekly.webm', start: 312 });
    expect(safeRecordingPlace('./assets/a.mp4')).toEqual({ file: 'assets/a.mp4', start: 0 });
    expect(safeRecordingPlace('assets/a.MP3#t=5:12')).toEqual({ file: 'assets/a.MP3', start: 312 });
    expect(safeRecordingPlace('assets/a.webm#t=10,20')).toEqual({ file: 'assets/a.webm', start: 10 });
  });

  it('is decoded once and checked as decoded', () => {
    expect(safeRecordingPlace('assets/my%20talk%20%281%29.webm#t=7')).toEqual({ file: 'assets/my talk (1).webm', start: 7 });
    expect(safeRecordingPlace('assets/%2e%2e/secret.webm')).toBeNull();
    expect(safeRecordingPlace('assets/a%2Fb%5Cc.webm')).toBeNull();
    expect(safeRecordingPlace('assets/a%.webm')).toBeNull();
  });

  it('is none for anything that is not a recording below assets/', () => {
    const none = [
      '',
      'weekly.webm#t=3',
      'videos/weekly.webm',
      '/assets/a.webm',
      '../assets/a.webm',
      'assets/../a.webm',
      'assets/./a.webm',
      'assets//a.webm',
      'assets\\a.webm',
      'https://example.org/assets/a.webm#t=3',
      'file:assets/a.webm',
      'assets/a.webm?x=1#t=3',
      'assets/a.png#t=3',
      'assets/a.svg',
      'assets/a.html#t=3',
      'assets/.webm',
      'assets/a.webm#t=%',
      'assets/a.webm#t=x',
      'assets/a.webm#t=-3',
      `assets/${'a'.repeat(600)}.webm`,
    ];
    for (const raw of none) expect(safeRecordingPlace(raw), raw).toBeNull();
  });
});

describe('a link to a recording in a text', () => {
  it('is a place with the words of the link, when the page asked for recordings', () => {
    expect(inlines('Agreed at [05:12](assets/videos/weekly.webm#t=312).')).toEqual([
      { t: 'text', text: 'Agreed at ' },
      { t: 'recording', file: 'assets/videos/weekly.webm', start: 312, children: [{ t: 'text', text: '05:12' }] },
      { t: 'text', text: '.' },
    ]);
  });

  it('stays what it was without the option: a relative address is no link, only its words', () => {
    expect(inlines('[05:12](assets/videos/weekly.webm#t=312)', false)).toEqual([
      { t: 'link', href: null, host: null, children: [{ t: 'text', text: '05:12' }] },
    ]);
  });

  it('leaves every other link alone', () => {
    expect(inlines('[a](https://example.org/a.webm#t=3) [b](notes.md) [c](assets/x.png)')).toEqual([
      { t: 'link', href: 'https://example.org/a.webm#t=3', host: 'example.org', children: [{ t: 'text', text: 'a' }] },
      { t: 'text', text: ' ' },
      { t: 'link', href: null, host: null, children: [{ t: 'text', text: 'b' }] },
      { t: 'text', text: ' ' },
      { t: 'link', href: null, host: null, children: [{ t: 'text', text: 'c' }] },
    ]);
  });

  it('does not end the reading of a text over a fragment that is not encoded', () => {
    expect(inlines('[x](assets/a.webm#t=%) and on')).toEqual([
      { t: 'link', href: null, host: null, children: [{ t: 'text', text: 'x' }] },
      { t: 'text', text: ' and on' },
    ]);
  });

  it('gives way to a reference of the app for the same address', () => {
    const [block] = parseMarkdown('[x](assets/a.webm#t=3)', {
      recordings: true,
      refs: (raw, where) => (where === 'link' && raw === 'assets/a.webm#t=3' ? { kind: 'file', href: '#file=a' } : null),
    });
    expect(block).toEqual({ t: 'p', children: [{ t: 'ref', kind: 'file', href: '#file=a', children: [{ t: 'text', text: 'x' }] }] });
  });

  it('reads back what stampLink writes, also for a name with blanks, brackets and signs of an address', () => {
    for (const file of ['assets/videos/weekly.webm', 'assets/my talk (1).webm', 'assets/a [b] & c.mp4', 'assets/\u00dcbung <x>.webm']) {
      const link = stampLink(file, 312) ?? '';
      expect(inlines(`Before ${link} after`), link).toEqual([
        { t: 'text', text: 'Before ' },
        { t: 'recording', file, start: 312, children: [{ t: 'text', text: '05:12' }] },
        { t: 'text', text: ' after' },
      ]);
    }
    expect(stampLink('assets/videos/weekly.webm', 312)).toBe('[05:12](assets/videos/weekly.webm#t=312)');
  });

  it('is written so that a person can read it: only what would break the address is encoded', () => {
    expect(stampLink('assets/my talk (1).webm', 5)).toBe('[00:05](assets/my%20talk%20%281%29.webm#t=5)');
    expect(stampLink('assets/a<b>.webm', 5)).toBe('[00:05](assets/a%3Cb%3E.webm#t=5)');
    const plain = 'assets/\u00dcbung-[1]&\u65e5\u672c.webm';
    expect(stampLink(plain, 5)).toBe(`[00:05](${plain}#t=5)`);
    expect(inlines(stampLink(plain, 5) ?? '')[0]).toEqual({ t: 'recording', file: plain, start: 5, children: [{ t: 'text', text: '00:05' }] });
  });

  it('writes a blank that is not ASCII as the bytes of the address, and reads it back', () => {
    // macOS puts U+202F before AM/PM in the name of a screen recording
    expect(stampLink('assets/a\u00a0b.webm', 5)).toBe('[00:05](assets/a%C2%A0b.webm#t=5)');
    expect(stampLink('assets/Recording 9.41\u202fAM.mov', 5)).toBe('[00:05](assets/Recording%209.41%E2%80%AFAM.mov#t=5)');
    expect(stampLink('assets/a\u3000b.webm', 5)).toBe('[00:05](assets/a%E3%80%80b.webm#t=5)');
    for (const blank of ['\u00a0', '\u202f', '\u3000', '\u2028', '\ufeff', '\u2003', '\u1680']) {
      const file = `assets/a${blank}b.webm`;
      const code = blank.codePointAt(0)?.toString(16);
      expect(inlines(`x ${stampLink(file, 7) ?? ''} y`)[1], code).toEqual({ t: 'recording', file, start: 7, children: [{ t: 'text', text: '00:07' }] });
    }
  });

  it('writes no link the reader would refuse: none for a name it does not take', () => {
    const names = [
      'assets/a#1.webm',
      'assets/50%.webm',
      'assets/a?b.webm',
      'assets/a:b.webm',
      'assets/a\\b.webm',
      'assets/a\u0001b.webm',
      'assets/a\u007fb.webm',
      'assets/fine name (2).webm',
      'assets/a\u00a0b.webm',
      'assets/a\u202fb.webm',
      'assets/a\u3000b.webm',
      'assets/a\u2028b.webm',
      'assets/a\ufeffb.webm',
      'assets/\u00dcbung.webm',
    ];
    for (const file of names) {
      const link = stampLink(file, 7);
      const encoded = file.replace(/[^ -~]/g, (c) => encodeURIComponent(c)).replace(/[%](?![0-9A-F]{2})/g, '%25').replace(/#/g, '%23').replace(/[?]/g, '%3F').replace(/ /g, '%20').replace(/[(]/g, '%28').replace(/[)]/g, '%29');
      const taken = safeRecordingPlace(`${encoded}#t=7`) !== null;
      expect(link !== null, file).toBe(taken);
      if (link !== null) expect(inlines(link)[0], file).toEqual({ t: 'recording', file, start: 7, children: [{ t: 'text', text: '00:07' }] });
    }
    expect(names.filter((file) => stampLink(file, 7) === null)).toHaveLength(7);
  });

  it('goes to the clipboard as its words: a path of the folder means nothing elsewhere', () => {
    expect(markdownHtml('At [05:12](assets/a.webm#t=312).')).toBe('<p>At 05:12.</p>');
  });
});
