// @vitest-environment jsdom
// The box "Update automatically": what it shows for each answer of the hub, what a click sends, and axe in both themes.
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import AutoUpdateBox from './AutoUpdateBox.svelte';
import { autoUpdateHintDue, autoUpdateLabels, autoUpdateOf, type AutoUpdateChange } from './autoUpdate';
import { kitTexts, lookup } from './i18n';

const labels = autoUpdateLabels((key) => lookup(kitTexts.en, key));
const doc = (over: object = {}) => ({ schema: 1, kind: 'hub.auto_update', own: false, all: false, hint_shown: true, state: 'ready', ...over });

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
});

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  flushSync();
};
async function show(ask: () => Promise<unknown>, send: (change: AutoUpdateChange) => Promise<unknown> = async () => doc()) {
  app = mount(AutoUpdateBox, { target: document.body, props: { ask, send, labels } });
  await settle();
}
const box = () => document.querySelector('input') as HTMLInputElement;
const text = () => document.querySelector('.kit-auto-update-text')?.textContent;
const alert = () => document.querySelector('[role="alert"]')?.textContent;

describe('AutoUpdateBox', () => {
  it('is clear and says when an update is installed, as the description of the box', async () => {
    await show(async () => doc());
    expect([box().checked, box().disabled]).toEqual([false, false]);
    expect(box().labels?.[0]?.textContent?.trim()).toBe('Update automatically');
    expect(document.getElementById(box().getAttribute('aria-describedby') ?? '')?.textContent).toBe(labels.when);
  });

  it('saves with the click and shows what the hub answers', async () => {
    const sent: AutoUpdateChange[] = [];
    await show(
      async () => doc(),
      async (change) => {
        sent.push(change);
        return doc(change);
      },
    );
    box().click();
    await settle();
    expect(sent).toEqual([{ own: true }]);
    expect(box().checked).toBe(true);
    expect(alert()).toBe('');
  });

  it('goes back when the choice was not saved, says so, and takes the words away with the next that is', async () => {
    let refuse = true;
    await show(
      async () => doc(),
      async (change) => {
        if (refuse) throw new Error('refused');
        return doc(change);
      },
    );
    box().click();
    await settle();
    expect(box().checked).toBe(false);
    expect(alert()).toBe(labels.notSaved);
    refuse = false;
    box().click();
    await settle();
    expect(box().checked).toBe(true);
    expect(alert()).toBe('');
  });

  it('keeps the last of two quick clicks, one request after the other', async () => {
    const sent: AutoUpdateChange[] = [];
    const open: (() => void)[] = [];
    await show(
      async () => doc(),
      (change) => {
        sent.push(change);
        return new Promise((resolve) => open.push(() => resolve(doc(change))));
      },
    );
    box().click();
    box().click();
    await settle();
    expect(sent).toEqual([{ own: true }]);
    open[0]?.();
    await settle();
    expect(sent).toEqual([{ own: true }, { own: false }]);
    open[1]?.();
    await settle();
    expect(box().checked).toBe(false);
  });

  it('is ticked and locked while hub-desktop updates every app, and says where to change that', async () => {
    await show(async () => doc({ all: true }));
    expect([box().checked, box().disabled]).toEqual([true, true]);
    expect(text()).toBe(labels.all);
  });

  it('can still be changed without hub-desktop, and says that nobody acts on it', async () => {
    await show(async () => doc({ own: true, state: 'no_hub' }));
    expect([box().checked, box().disabled]).toEqual([true, false]);
    expect(text()).toBe(labels.noHub);
  });

  it.each([
    ['broken', 'broken'],
    ['no_folder', 'noFolder'],
  ] as const)('is locked when no choice can be kept (%s)', async (state, label) => {
    await show(async () => doc({ state }));
    expect([box().checked, box().disabled]).toEqual([false, true]);
    expect(text()).toBe(labels[label]);
  });

  it('shows no box for an answer it cannot read, rather than a clear one', async () => {
    for (const ask of [async () => ({ own: true }), async () => doc({ state: 'later' }), () => Promise.reject(new Error('404'))]) {
      await show(ask);
      expect(box()).toBeNull();
      expect(text()).toBe(labels.notRead);
      if (app) await unmount(app);
      app = undefined;
    }
  });

  it('has the hint due once, and only while nothing is ticked and somebody acts on the box', () => {
    const due = (over: object) => autoUpdateHintDue(autoUpdateOf(doc({ hint_shown: false, ...over })));
    expect(due({})).toBe(true);
    for (const over of [{ hint_shown: true }, { own: true }, { all: true }, { state: 'no_hub' }]) expect(due(over)).toBe(false);
    expect(autoUpdateHintDue(null)).toBe(false);
  });

  it('is sound for axe in both themes, open and locked', async () => {
    for (const over of [{}, { all: true }]) {
      await show(async () => doc(over));
      for (const theme of ['light', 'dark'] as const) {
        document.documentElement.setAttribute('data-theme', theme);
        const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
        expect(result.violations.map((v) => v.id), theme).toEqual([]);
      }
      if (app) await unmount(app);
      app = undefined;
    }
  });
});
