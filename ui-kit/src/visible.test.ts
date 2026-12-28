import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { everyWhileVisible, latestWins, whenVisible, type VisibleDocument } from './visible';

/** The part of Node's `process` used here: the kit has no types of Node. */
const { process } = globalThis as unknown as {
  process: Record<'on' | 'off', (event: 'unhandledRejection', listener: (reason: unknown) => void) => void>;
};

function fakeDocument(hidden = false) {
  const listeners = new Set<() => void>();
  const doc: VisibleDocument & { hidden: boolean; show(shown: boolean): void; listening(): number } = {
    hidden,
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
    show(shown) {
      doc.hidden = !shown;
      for (const listener of [...listeners]) listener();
    },
    listening: () => listeners.size,
  };
  return doc;
}

describe('whenVisible', () => {
  it('goes on at once while the page is seen', async () => {
    const doc = fakeDocument();
    await whenVisible(doc);
    expect(doc.listening()).toBe(0);
  });

  it('lets every loop that waited go on when the page is seen again, and leaves nothing behind', async () => {
    const doc = fakeDocument(true);
    const went: string[] = [];
    const waits = ['one', 'two'].map((name) => whenVisible(doc).then(() => went.push(name)));
    doc.show(false);
    await Promise.resolve();
    expect(went).toEqual([]);
    doc.show(true);
    await Promise.all(waits);
    expect(went).toEqual(['one', 'two']);
    expect(doc.listening()).toBe(0);
  });
});

describe('everyWhileVisible', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('asks once a turn while the page is seen, and no more once it is ended', async () => {
    const doc = fakeDocument();
    const ask = vi.fn();
    const end = everyWhileVisible(1000, ask, doc);
    await pass(999);
    expect(ask).not.toHaveBeenCalled();
    await pass(2001);
    expect(ask).toHaveBeenCalledTimes(3);
    end();
    doc.show(true);
    await pass(5000);
    expect(ask).toHaveBeenCalledTimes(3);
    expect([doc.listening(), vi.getTimerCount()]).toEqual([0, 0]);
  });

  it('asks nothing while the page is hidden, and once at once when it is back', async () => {
    const doc = fakeDocument();
    const ask = vi.fn();
    everyWhileVisible(1000, ask, doc);
    doc.show(false);
    expect(vi.getTimerCount()).toBe(0);
    await pass(10_000);
    expect(ask).not.toHaveBeenCalled();
    doc.show(true);
    await pass(0);
    expect(ask).toHaveBeenCalledTimes(1);
    await pass(999);
    expect(ask).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('starts in a page that is not seen yet without an ask', async () => {
    const doc = fakeDocument(true);
    const ask = vi.fn();
    everyWhileVisible(1000, ask, doc);
    await pass(5000);
    expect(ask).not.toHaveBeenCalled();
    doc.show(true);
    await pass(0);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('keeps the turn of a page that was away only for a moment', async () => {
    const doc = fakeDocument();
    const ask = vi.fn();
    everyWhileVisible(1000, ask, doc);
    await pass(400);
    doc.show(false);
    await pass(100);
    doc.show(true);
    await pass(499);
    expect(ask).not.toHaveBeenCalled();
    await pass(1);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('never asks while the last ask has no answer, also when the page comes back', async () => {
    const doc = fakeDocument();
    let answer: () => void = () => {};
    const ask = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    everyWhileVisible(1000, ask, doc);
    await pass(3000);
    doc.show(false);
    doc.show(true);
    await pass(3000);
    expect(ask).toHaveBeenCalledTimes(1);
    answer();
    await pass(1000);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('goes on after an ask that failed, and does not hide the failure', async () => {
    const failures: unknown[] = [];
    const heard = (reason: unknown): void => void failures.push(reason);
    process.on('unhandledRejection', heard);
    try {
      const boom = new Error('boom');
      const ask = vi.fn(() => {
        throw boom;
      });
      const end = everyWhileVisible(1000, ask, fakeDocument());
      await pass(2000);
      expect(ask).toHaveBeenCalledTimes(2);
      end();
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(failures).toEqual([boom, boom]);
    } finally {
      process.off('unhandledRejection', heard);
    }
  });

  it('does not stand still for as long as the clock was set back', async () => {
    const ask = vi.fn();
    const doc = fakeDocument();
    everyWhileVisible(1000, ask, doc);
    vi.setSystemTime(Date.now() - 3_600_000);
    doc.show(true);
    await pass(1000);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe('latestWins', () => {
  it('knows only the newest ask as current, whichever answer comes first', () => {
    const newest = latestWins();
    const first = newest();
    expect(first()).toBe(true);
    const second = newest();
    expect([first(), second()]).toEqual([false, true]);
    expect(latestWins()()()).toBe(true);
    expect(second()).toBe(true);
  });
});
