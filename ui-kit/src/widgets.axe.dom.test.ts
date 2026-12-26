// @vitest-environment jsdom
// The widgets with axe (roles, names, states, the relations between them), in the light and in the dark theme. jsdom
// has no layout and no colours, so axe cannot measure contrast here: the contrast of the colours is held in
// tokens.test.ts from the values of tokens.css, and what these runs hold is that the markup is the same, and sound, in
// both themes.
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CodePlaces from './CodePlaces.svelte';
import ContextMenu from './ContextMenu.svelte';
import EmojiPicker from './EmojiPicker.svelte';
import MenuBar from './MenuBar.svelte';
import MultiSelect from './MultiSelect.svelte';
import { HubClient } from './client';
import Devices from './Devices.svelte';
import PairRequests from './PairRequests.svelte';
import SignOutButton from './SignOutButton.svelte';
import VideoFloat from './VideoFloat.svelte';
import { videoFloatLabels } from './video-time';
import { contextTarget, ContextRegistry } from './contextmenu';
import { emojiPickerLabels, loadEmojis } from './emoji';
import { kitTexts, lookup } from './i18n';
import type { Menu } from './menu';
import { installTooltips, TIP_ID } from './tooltip';

const noop = () => {};
const settle = async () => {
  await tick();
  await tick();
};

let app: ReturnType<typeof mount> | undefined;
let uninstall: (() => void) | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  uninstall?.();
  uninstall = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
  vi.useRealTimers();
});

/** The violations of axe on the page as it is now (contrast is left to tokens.test.ts: it cannot be measured here). */
async function violations(theme: 'light' | 'dark'): Promise<string[]> {
  document.documentElement.setAttribute('data-theme', theme);
  const result = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const themes = ['light', 'dark'] as const;

describe('axe on the widgets', () => {
  const menus: Menu[] = [
    { id: 'file', label: 'File', items: [{ kind: 'action', label: 'New', onselect: noop }, { kind: 'action', label: 'Quit', onselect: noop }] },
    { id: 'edit', label: 'Edit', items: [{ kind: 'action', label: 'Copy', onselect: noop }] },
  ];

  it('MenuBar, with a menu open', async () => {
    app = mount(MenuBar, { target: document.body, props: { menus, label: 'Main' } });
    flushSync();
    const first = document.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
    first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await settle();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('MultiSelect, with the group open', async () => {
    const options = Array.from({ length: 12 }, (_, i) => ({ value: `v${i}`, label: `Option ${i}` }));
    app = mount(MultiSelect, {
      target: document.body,
      props: { label: 'Areas', options, selected: ['v1'], onchange: noop, resetLabel: 'Reset', searchLabel: 'Search' },
    });
    flushSync();
    document.querySelector<HTMLButtonElement>('button.trigger')?.click();
    await settle();
    expect(document.querySelector('.popup')).not.toBeNull();
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('ContextMenu, open', async () => {
    document.body.innerHTML = '<button id="card">Card</button>';
    const registry = new ContextRegistry();
    contextTarget(document.getElementById('card')!, { kind: 'tile', id: 't1' });
    registry.provide('tile', () => [
      { kind: 'action', label: 'Open', onselect: noop },
      { kind: 'check', label: 'Pinned', checked: true, onselect: noop },
      { kind: 'radio', label: 'Sorted', checked: false, onselect: noop },
    ]);
    app = mount(ContextMenu, { target: document.body, props: { registry, label: 'Context menu' } });
    flushSync();
    const card = document.getElementById('card') as HTMLButtonElement;
    card.focus();
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    await settle();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('Tooltip, shown on a button', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<button id="a" data-hint="A hint">A</button>';
    uninstall = installTooltips(document, window, { regionLabel: () => 'Hints' });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    document.getElementById('a')?.focus();
    vi.advanceTimersByTime(2000);
    expect((document.getElementById(TIP_ID) as HTMLElement).hidden).toBe(false);
    vi.useRealTimers();
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('Devices with a paired device', async () => {
    const devices = [{ id: 'aa', name: 'Fairphone', level: 'change', paired: 1, last_used: null }];
    const fetchFn = async (url: string) =>
      new Response(JSON.stringify(String(url).includes('requests') ? { requests: [] } : { devices }), { status: 200 });
    const text = () => 'words';
    const requests = {
      title: 'Pairing requests', empty: 'None', about: text, numberLabel: text, accept: 'Accept', deny: 'Deny',
      accepted: text, wrong: text, closed: 'Closed', denied: 'Denied', paused: text, resume: 'Resume', full: 'Full',
      known: 'Known', gone: 'Gone', failed: 'Failed',
    };
    app = mount(Devices, {
      target: document.body,
      props: {
        client: new HubClient(fetchFn as typeof fetch, '/api/testing'),
        interval: 60_000,
        words: {
          title: 'Paired devices', empty: 'None', about: text, remove: 'Remove', removeNamed: (n: string) => `Remove ${n}`,
          ask: text, keep: 'Keep', removed: text, failed: 'Failed', requests,
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
    expect(document.querySelectorAll('li button')).toHaveLength(1);
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('PairRequests with a waiting request', async () => {
    const list = { requests: [{ request: 'aa', name: 'Fairphone', sender: null, seconds: 200 }], paused_seconds: 30 };
    const fetchFn = async () => new Response(JSON.stringify(list), { status: 200 });
    const text = () => 'words';
    app = mount(PairRequests, {
      target: document.body,
      props: {
        client: new HubClient(fetchFn as typeof fetch, '/api/testing'),
        interval: 60_000,
        words: {
          title: 'Pairing requests',
          empty: 'None',
          about: text,
          numberLabel: () => 'Number on the phone',
          accept: 'Accept',
          deny: 'Deny',
          accepted: text,
          wrong: text,
          closed: 'Closed',
          denied: 'Denied',
          paused: text,
          resume: 'Resume',
          full: 'Full',
          known: 'Known',
          gone: 'Gone',
          failed: 'Failed',
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
    expect(document.querySelector('input')).not.toBeNull();
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('SignOutButton, ready and while signing out', async () => {
    app = mount(SignOutButton, {
      target: document.body,
      props: { label: 'Sign out', hint: 'Ends the session on this device.', onsignout: () => new Promise(noop) },
    });
    flushSync();
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
    document.querySelector<HTMLButtonElement>('button.sign-out')?.click();
    flushSync();
    expect(document.querySelector<HTMLButtonElement>('button.sign-out')?.disabled).toBe(true);
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('CodePlaces, with every state of a place', async () => {
    const places = [
      {
        place: 'lua/a.lua#M.f',
        repo: 'tasks.nvim',
        path: 'lua/a.lua',
        name: 'M.f',
        docmap: 'found',
        open: true,
        github: 'https://github.com/o/t',
        github_file: 'https://github.com/o/t/blob/HEAD/lua/a.lua',
      },
      { place: 'appkit:src/b.rs#g', repo: 'appkit', path: 'src/b.rs', name: 'g', docmap: 'stale', open: true },
      { place: 'docmap.nvim:', repo: 'docmap.nvim', path: '', docmap: 'no_map' },
    ] as const;
    app = mount(CodePlaces, {
      target: document.body,
      props: {
        places,
        onopen: noop,
        labels: {
          title: 'Affects',
          repo: (name: string) => `Repo ${name}`,
          docmap: 'In docmap',
          docmapHint: 'Opens the place in the map.',
          github: 'GitHub',
          githubHint: 'The repo on GitHub.',
          file: 'File',
          fileHint: 'The file on GitHub.',
          stale: 'stale',
          staleHint: 'The map no longer names it.',
          noMap: 'no map',
          noMapHint: 'The repo has no map.',
        },
      },
    });
    flushSync();
    expect(document.querySelectorAll('.code-places li')).toHaveLength(3);
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('EmojiPicker, open with a group and with the hits of a search', async () => {
    // jsdom has no modal: showModal() only sets `open`.
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    await loadEmojis('en');
    const labels = emojiPickerLabels((key) => lookup(kitTexts.en, key));
    app = mount(EmojiPicker, { target: document.body, props: { open: true, lang: 'en', labels, onpick: noop, onclose: noop } });
    flushSync();
    for (let i = 0; i < 4; i++) await tick();
    expect(document.querySelectorAll('ul.emojis button').length).toBeGreaterThan(50);
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    input.value = 'rocket';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    await settle();
    expect(document.querySelector('select')).toBeNull();
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('VideoFloat, with a recording and its chapters, and while it is read', async () => {
    // jsdom has a dialog but shows nothing: show() only sets `open`.
    HTMLDialogElement.prototype.show = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    const labels = videoFloatLabels((key) => lookup(kitTexts.en, key));
    const chapters = [
      { start: 0, end: 90, title: 'Welcome' },
      { start: 90, end: 300, title: 'The plan' },
    ];
    const props = { open: true, src: 'blob:one', title: 'Weekly', chapters, labels, onclose: noop, oninsertstamp: noop, onchapterhere: noop };
    app = mount(VideoFloat, { target: document.body, props });
    flushSync();
    await settle();
    expect(document.querySelectorAll('[data-video-chapters] button')).toHaveLength(2);
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
    await unmount(app);
    app = mount(VideoFloat, { target: document.body, props: { ...props, src: null, progress: 0.4 } });
    flushSync();
    await settle();
    expect(document.querySelector('[data-video-loading]')).not.toBeNull();
    for (const theme of themes) expect(await violations(theme), theme).toEqual([]);
  });

  it('finds a fault (so that an empty list means something): a button without a name', async () => {
    document.body.innerHTML = '<button></button>';
    expect(await violations('dark')).not.toEqual([]);
  });
});
