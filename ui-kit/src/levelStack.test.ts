import { beforeEach, expect, it } from 'vitest';
import { LevelStack, type Level, type LevelsOptions, type LevelWindow } from './levelStack.svelte';

/** A window with a history as a browser keeps it: entries with a state and an address. */
class FakeWindow implements LevelWindow {
  entries: { state: unknown; hash: string }[];
  at = 0;
  listeners = new Set<() => void>();
  /** A browser goes back after the call has returned: set, the step waits here. */
  later: (() => void)[] | null = null;
  constructor(hash = '') {
    this.entries = [{ state: null, hash }];
  }
  get location() {
    return { pathname: '/', search: '', hash: this.entries[this.at]!.hash };
  }
  get history() {
    const entry = (state: unknown, url?: string | URL | null) => ({
      state: structuredClone(state),
      hash: url === undefined || url === null ? this.location.hash : String(url).replace(/^[^#]*/, ''),
    });
    return {
      state: this.entries[this.at]!.state,
      pushState: (state: unknown, _: string, url?: string | URL | null) => {
        this.entries = [...this.entries.slice(0, this.at + 1), entry(state, url)];
        this.at += 1;
      },
      replaceState: (state: unknown, _: string, url?: string | URL | null) => {
        this.entries[this.at] = entry(state, url);
      },
      back: () => void (this.later ? this.later.push(() => this.go(-1)) : this.go(-1)),
    };
  }
  go(by: number): void {
    if (this.at + by < 0 || this.at + by >= this.entries.length) throw new Error('left the page');
    this.at += by;
    for (const tell of this.listeners) tell();
  }
  addEventListener(_: 'popstate', listener: () => void): void {
    this.listeners.add(listener);
  }
  removeEventListener(_: 'popstate', listener: () => void): void {
    this.listeners.delete(listener);
  }
}

const task = (id: string): Level => ({ kind: 'task', id, title: `Task ${id}` });
const note = (id: string): Level => ({ kind: 'note', id, title: `Note ${id}` });
const OPTIONS: LevelsOptions = {
  toRoute: (levels) => Object.fromEntries(levels.map((l) => [l.kind, l.id])),
  fromRoute: (route) => [...(route['task'] ? [task(route['task'])] : []), ...(route['note'] ? [note(route['note'])] : [])],
};
let win: FakeWindow;
const ids = (stack: LevelStack) => stack.levels.map((l) => l.id);
const open = (hash = '') => {
  win = new FakeWindow(hash);
  const stack = new LevelStack(OPTIONS, win);
  stack.start();
  return stack;
};
beforeEach(() => open());

it('goes deeper and back, each level with an address, and the browser does the same as the button', () => {
  const stack = open();
  expect([stack.top, win.location.hash]).toEqual([null, '']);
  stack.open(task('a'));
  stack.open(note('n'));
  expect(ids(stack)).toEqual(['a', 'n']);
  expect(win.location.hash).toBe('#task=a&note=n');
  stack.back();
  expect([ids(stack), win.at, win.location.hash]).toEqual([['a'], 1, '#task=a']);
  // The gesture of the phone.
  win.go(-1);
  expect([ids(stack), win.at]).toEqual([[], 0]);
  win.go(2);
  expect(ids(stack)).toEqual(['a', 'n']);
  stack.back();
  stack.back();
  expect(win.at).toBe(0);
  // At the first level there is nowhere to go: the button never leaves the page.
  stack.back();
  expect(win.at).toBe(0);
});

it('a second click before the browser has gone back is no second step', () => {
  const stack = open();
  stack.open(task('a'));
  win.later = [];
  stack.back();
  stack.back();
  expect(win.later).toHaveLength(1);
  win.later.shift()!();
  expect([ids(stack), win.at]).toEqual([[], 0]);
  // It is one step that is held back, not the button.
  stack.open(task('b'));
  stack.back();
  expect(win.later).toHaveLength(1);
});

it('a page that starts at a deep level has every level under it, and goes back without leaving', () => {
  const stack = open('#task=a&note=n');
  expect(ids(stack)).toEqual(['a', 'n']);
  stack.back();
  expect([ids(stack), win.at, win.entries.length, win.location.hash]).toEqual([['a'], 0, 1, '#task=a']);
  stack.open(note('m'));
  stack.back();
  expect([ids(stack), win.at]).toEqual([['a'], 0]);
  stack.back();
  expect([ids(stack), win.location.hash]).toEqual([[], '']);
});

it('a reload finds the levels and the way back in the history', () => {
  const stack = open();
  stack.open(task('a'));
  stack.open(note('n'));
  stack.rename('Renamed');
  const again = new LevelStack(OPTIONS, win);
  again.start();
  expect(again.top).toEqual({ kind: 'note', id: 'n', title: 'Renamed' });
  again.back();
  expect([ids(again), win.at]).toEqual([['a'], 1]);
});

it('opens a level once, and a rename is no step', () => {
  const stack = open();
  stack.open(task('a'));
  stack.open({ ...task('a'), title: 'again' });
  stack.rename('New name');
  stack.rename('New name');
  expect([stack.levels.length, win.entries.length, stack.top?.title]).toEqual([1, 2, 'New name']);
  stack.back();
  stack.rename('nothing to rename');
  expect(stack.levels).toEqual([]);
});

it('an address that was typed is gone to; a foreign state is not taken for a stack; a pairing is left alone', () => {
  const stack = open();
  stack.open(task('a'));
  win.entries.push({ state: { appkitLevels: 1, levels: [{ kind: 'x' }], under: 1 }, hash: '#task=b' });
  win.go(1);
  expect(ids(stack)).toEqual(['b']);
  const paired = open('#pair=secret');
  expect(win.entries[0]!.state).toBeNull();
  paired.open(task('a'));
  expect(win.location.hash).toBe('#pair=secret');
});

it('stops following when it is told to', () => {
  win = new FakeWindow();
  const stack = new LevelStack(OPTIONS, win);
  const stop = stack.start();
  stack.open(task('a'));
  stop();
  win.go(-1);
  expect(ids(stack)).toEqual(['a']);
});
