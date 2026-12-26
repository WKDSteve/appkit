// @vitest-environment jsdom
// The devices on the page of the PC: the requests above, the paired devices under them, and no removal without the
// answer to the question that names the device.
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type HubClient } from './client';
import Devices, { type DeviceWords } from './Devices.svelte';

const words: DeviceWords = {
  title: 'Paired devices',
  empty: 'None.',
  about: (level, paired, lastUsed) => `${level}, paired ${paired}, seen ${lastUsed ?? 'never'}`,
  remove: 'Remove',
  removeNamed: (name) => `Remove ${name}`,
  ask: (name) => `Remove ${name}? It has to pair again.`,
  keep: 'Keep',
  removed: (name) => `Removed ${name}.`,
  failed: 'Not reached.',
  requests: {
    title: 'Requests',
    empty: 'No request.',
    about: () => '',
    numberLabel: (name) => `Number of ${name}`,
    accept: 'Accept',
    deny: 'Deny',
    accepted: (n) => n,
    wrong: (l) => `${l}`,
    closed: 'closed',
    denied: 'denied',
    paused: (s) => `${s}`,
    resume: 'Resume',
    full: 'full',
    known: 'known',
    gone: 'gone',
    failed: 'failed',
  },
};

function hub(options: { status?: number } = {}) {
  let devices = [{ id: 'a'.repeat(32), name: 'Fairphone', level: 'change', paired: 1, last_used: null, confirm: true }];
  const posts: [string, unknown][] = [];
  const client = {
    json: async (path: string) => {
      if (options.status) throw new ApiError(options.status, 'x', 'no');
      return path === '/api/devices' ? { devices } : { requests: [] };
    },
    post: async (path: string, body: unknown) => {
      posts.push([path, body]);
      devices = [];
    },
    postJson: async () => ({}),
  } as unknown as HubClient<unknown>;
  return { client, posts };
}

beforeAll(() => {
  // jsdom has the element and not its two methods.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

async function tick(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
}

async function build(h: ReturnType<typeof hub>) {
  vi.useFakeTimers();
  app = mount(Devices, { target: document.body, props: { client: h.client, words, interval: 1000 } });
  await tick();
}

const text = () => document.body.textContent ?? '';
const named = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const inDialog = (label: string) => [...document.querySelectorAll('dialog button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;

describe('the devices on the page of the PC', () => {
  it('lists them under the requests and removes one only after the question that names it', async () => {
    const h = hub();
    await build(h);
    expect(text().indexOf('Requests')).toBeLessThan(text().indexOf('Paired devices'));
    expect(text()).toContain('change, paired 1, seen never');

    named('Remove Fairphone')!.click();
    await tick();
    expect(document.querySelector('dialog')!.open).toBe(true);
    expect(text()).toContain('Remove Fairphone? It has to pair again.');
    inDialog('Keep').click();
    await tick();
    expect(h.posts).toEqual([]);

    named('Remove Fairphone')!.click();
    await tick();
    inDialog('Remove').click();
    await tick();
    expect(h.posts).toEqual([['/api/devices/revoke', { device: 'a'.repeat(32) }]]);
    expect(text()).toContain('Removed Fairphone.');
    expect(text()).toContain('None.');
    expect(document.activeElement?.textContent).toBe('Paired devices');
  });

  it('shows nothing to a page that is not the one of the PC, or at an older hub', async () => {
    for (const status of [403, 404]) {
      await build(hub({ status }));
      expect(text().trim(), `${status}`).toBe('');
      await unmount(app!);
      app = undefined;
    }
  });
});
