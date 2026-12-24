import { describe, expect, it } from 'vitest';
import { diffLines, foldSame, splitLines, type DiffLine } from './linediff';

const short = (lines: readonly DiffLine[]): string[] => lines.map((l) => `${l.op} ${l.text}`);

describe('diffLines', () => {
  it('keeps what is common and removes before it adds', () => {
    expect(short(diffLines('a\nb\nc\n', 'a\nx\nc\nd\n'))).toEqual(['same a', 'del b', 'add x', 'same c', 'add d']);
  });

  it('no file is the empty text: all added or all removed', () => {
    expect(short(diffLines('', 'a\nb'))).toEqual(['add a', 'add b']);
    expect(short(diffLines('a\nb', ''))).toEqual(['del a', 'del b']);
    expect(diffLines('', '')).toEqual([]);
  });

  it('line endings are not compared', () => {
    expect(splitLines('a\r\nb\r\n')).toEqual(['a', 'b']);
    expect(diffLines('a\r\nb\r\n', 'a\nb').every((l) => l.op === 'same')).toBe(true);
  });

  it('a repeated line does not break the common part', () => {
    expect(short(diffLines('x\na\nx\n', 'a\nx\nx\n'))).toEqual(['del x', 'same a', 'add x', 'same x']);
  });
});

describe('foldSame', () => {
  it('leaves out unchanged lines away from a change and keeps the context', () => {
    const before = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].join('\n');
    const after = ['1', '2', '3', '4', 'five', '6', '7', '8', '9'].join('\n');
    const rows = foldSame(diffLines(before, after), 1);
    expect(rows.map((r) => (r.op === 'skip' ? `skip ${r.count}` : `${r.op} ${r.text}`))).toEqual([
      'skip 3', 'same 4', 'del 5', 'add five', 'same 6', 'skip 3',
    ]);
  });
});
