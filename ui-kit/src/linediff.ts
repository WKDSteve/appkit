// The difference of two texts line by line, for the storage tab (`RepoPanel.svelte`): what a phone changed against
// the version it read. Line endings are not compared (a text with other endings only has no changed line).

export type DiffLine = { op: 'same' | 'add' | 'del'; text: string };
/** A row as it is shown: a line, or a run of unchanged lines that is left out. */
export type DiffRow = DiffLine | { op: 'skip'; count: number };

/** Unchanged lines kept on each side of a change. */
export const DIFF_CONTEXT = 3;
/** Above this product of the changed parts' lengths, every old line is removed and every new one added. */
export const MAX_DIFF_CELLS = 4_000_000;

export function splitLines(text: string): string[] {
  if (text === '') return [];
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

/** The lines of `before` and `after` in one list: a longest common subsequence stays, the rest is removed or added. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const same = (text: string): DiffLine => ({ op: 'same', text });
  const middle = changed(a.slice(start, a.length - end), b.slice(start, b.length - end));
  return [...a.slice(0, start).map(same), ...middle, ...a.slice(a.length - end).map(same)];
}

function changed(a: string[], b: string[]): DiffLine[] {
  const del = (text: string): DiffLine => ({ op: 'del', text });
  const add = (text: string): DiffLine => ({ op: 'add', text });
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || n * m > MAX_DIFF_CELLS) return [...a.map(del), ...b.map(add)];
  // length[i * w + j]: the longest common subsequence of a from i and b from j.
  const w = m + 1;
  const length = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      length[i * w + j] = a[i] === b[j] ? length[(i + 1) * w + j + 1]! + 1 : Math.max(length[(i + 1) * w + j]!, length[i * w + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: 'same', text: a[i]! });
      i += 1;
      j += 1;
    } else if (length[(i + 1) * w + j]! >= length[i * w + j + 1]!) {
      out.push(del(a[i]!));
      i += 1;
    } else {
      out.push(add(b[j]!));
      j += 1;
    }
  }
  return [...out, ...a.slice(i).map(del), ...b.slice(j).map(add)];
}

/** Leave out unchanged lines farther than `context` from a change (a run of one line stays: its mark is no shorter). */
export function foldSame(lines: readonly DiffLine[], context = DIFF_CONTEXT): DiffRow[] {
  const near = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, i) => {
    if (line.op === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k += 1) near[k] = true;
  });
  const out: DiffRow[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i;
    while (j < lines.length && !near[j]) j += 1;
    if (j - i > 1) {
      out.push({ op: 'skip', count: j - i });
      i = j;
    } else {
      out.push(lines[i]!);
      i += 1;
    }
  }
  return out;
}
