// @vitest-environment jsdom
// The panel "Machines": what it shows, when it asks (as often as the answer says, not while the page is hidden), what
// "Read again" does, and axe in both themes.
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PoolPanel from './PoolPanel.svelte';
import { coreTexts, lookup } from './i18n';
import golden from './pool.golden.json';
import { poolTexts, type PoolText } from './pool';

const words = { ...coreTexts.en, ...poolTexts.en };
const t: PoolText = (key, params) => lookup(words, key, params);
const NOW = Date.parse('2026-12-25T16:00:00Z');
const answer = (change: object = {}) => ({ ...golden, ...change });

let app: ReturnType<typeof mount> | undefined;
let hidden = false;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
});
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type Load = (refresh: boolean) => Promise<unknown>;
async function show(load: Load): Promise<void> {
  app = mount(PoolPanel, { target: document.body, props: { load, t, lang: 'en' } });
  await settle();
}
const settle = async () => {
  await vi.advanceTimersByTimeAsync(0);
  flushSync();
};
const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
};
const setHidden = (value: boolean) => {
  hidden = value;
  document.dispatchEvent(new Event('visibilitychange'));
};
const card = (id: string) => document.querySelector(`[data-machine="${id}"]`) as HTMLElement;
const note = () => document.querySelector('[role="status"]') as HTMLElement;
const button = () => document.querySelector('[data-pool-refresh]') as HTMLButtonElement;
const status = () => (document.querySelector('[data-pool]') as HTMLElement).dataset['status'];

describe('PoolPanel', () => {
  it('shows each machine with its state in a word, its places and what runs', async () => {
    await show(async () => answer());
    expect(card('local').querySelector('.kit-pool-state')?.textContent).toMatch(/busy, this computer/);
    expect(card('local').querySelector('[data-row="places"] dd')?.textContent).toBe('0 of 1 free');
    expect(card('attic').querySelector('[data-row="places"] dd')?.textContent).toBe('2 of 2 free');
    expect(card('linux').querySelector('[data-row="places"] dd')?.textContent).toBe('not known');
    expect(card('shelf').textContent).toContain('asleep');
    expect(note().textContent).toBe('');
  });

  it('shows below the machines what waits to land, and what of it could not be read', async () => {
    const shown = () => document.querySelector('[data-pool-landings]');
    let landings: object | undefined = golden.landings;
    await show(async () => answer({ landings }));
    const list = shown()?.querySelector('ul') as HTMLElement;
    expect(document.getElementById(list.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Waiting to land');
    expect([...list.querySelectorAll('li')].map((li) => li.lastElementChild?.textContent)).toEqual([
      'waiting, example.nvim, 89ab012, high risk, for 2 h, one more approval',
      'landing, other.nvim, cdef456, for 20 min',
    ]);
    landings = { entries: [], more: 0, unread: true };
    await pass(60_000);
    expect(shown()?.querySelector('ul')).toBeNull();
    expect(shown()?.textContent).toContain('could not be read');
    for (landings of [undefined, { entries: [], more: 0, unread: false }]) {
      await pass(60_000);
      expect(shown()).toBeNull();
    }
  });

  it.each(['empty', 'unavailable', 'unsupported'] as const)('without a pool (%s) shows only what to do', async (why) => {
    await show(async () => answer({ status: why, machines: [], fetched: null, landings: undefined }));
    expect(note().textContent).toBe(poolTexts.en[`kit.pool.status.${why}`]);
    expect(document.querySelector('.kit-pool-list, [data-pool-landings]')).toBeNull();
    const said = (document.querySelector('[data-pool]') as HTMLElement).textContent?.replace(/\s+/g, ' ').trim();
    expect(said).toBe(`Machines Read again ${note().textContent}`);
  });

  it('asks again as often as the answer says it is worth it', async () => {
    const load = vi.fn<Load>(async () => answer({ status: 'unavailable', machines: [], fetched: null, again: 600 }));
    await show(load);
    expect(note().textContent).toBe(poolTexts.en['kit.pool.status.unavailable']);
    await pass(599_000);
    expect(load).toHaveBeenCalledTimes(1);
    await pass(1_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls.every(([refresh]) => !refresh)).toBe(true);
  });

  it('asks nothing while the page is hidden, and at once what was due when it is seen again', async () => {
    const load = vi.fn<Load>(async () => answer());
    await show(load);
    setHidden(true);
    await pass(120_000);
    expect(load).toHaveBeenCalledTimes(1);
    setHidden(false);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('asks no second time when the page comes back while an answer is on its way', async () => {
    let done: (value: unknown) => void = () => {};
    let slow = false;
    const load = vi.fn<Load>(() => (slow ? new Promise((r) => (done = r)) : Promise.resolve(answer())));
    await show(load);
    slow = true;
    button().click();
    await pass(70_000);
    setHidden(true);
    setHidden(false);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    done(answer({ status: 'empty', machines: [] }));
    await settle();
    expect(status()).toBe('empty');
    // And it goes on asking.
    await pass(60_000);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('takes the word about the reading away with the next answer', async () => {
    await show(async () => answer());
    button().click();
    await settle();
    expect(note().textContent).toBe('Machines read again.');
    await pass(60_000);
    expect(note().textContent).toBe('');
  });

  it('reads again at once, once per press, keeps the focus and says so', async () => {
    let done: (value: unknown) => void = () => {};
    const load = vi.fn<Load>((refresh) => (refresh ? new Promise((r) => (done = r)) : Promise.resolve(answer())));
    await show(load);
    button().focus();
    button().click();
    button().click();
    await settle();
    expect(load.mock.calls).toEqual([[false], [true]]);
    expect(button().getAttribute('aria-disabled')).toBe('true');
    done(answer());
    await settle();
    expect(document.activeElement).toBe(button());
    expect(button().getAttribute('aria-disabled')).toBe('false');
    expect(note().textContent).toBe('Machines read again.');
  });

  it('drops the answer of an older ask that comes after a newer one', async () => {
    let slow: (value: unknown) => void = () => {};
    const load: Load = (refresh) => (refresh ? Promise.resolve(answer()) : new Promise((r) => (slow = r)));
    await show(load);
    button().click();
    await settle();
    expect(status()).toBe('ok');
    slow(answer({ status: 'empty', machines: [] }));
    await settle();
    expect(status()).toBe('ok');
  });

  it('keeps the list when the app does not answer, says that it is old, and recovers', async () => {
    let fail = false;
    await show(async () => {
      if (fail) throw new Error('no answer');
      return answer();
    });
    fail = true;
    await pass(60_000);
    expect(status()).toBe('unreachable');
    expect(card('attic')).not.toBeNull();
    expect(note().textContent).toContain('last one that was read');
    expect(document.querySelector('.kit-pool-list')?.hasAttribute('data-stale')).toBe(true);
    fail = false;
    await pass(15_000);
    expect(status()).toBe('ok');
    expect(note().textContent).toBe('');
  });

  it('asks no more once it is gone', async () => {
    const load = vi.fn<Load>(async () => answer());
    await show(load);
    if (app) await unmount(app);
    app = undefined;
    await pass(120_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it.each(['light', 'dark'])('axe finds nothing (%s)', async (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    await show(async () => answer({ status: 'timeout', stale: true }));
    vi.useRealTimers();
    const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});
