// @vitest-environment jsdom
// The pairing requests on the PC: a field per request, the number as typed (with its leading zero), no number before the
// right one, and nothing on a page or a hub that has no such routes.
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubClient } from './client';
import source from './PairRequests.svelte?raw';
import PairRequests, { type PairRequestWords } from './PairRequests.svelte';

const words: PairRequestWords = {
  title: 'Pairing requests',
  empty: 'No request waits.',
  about: (sender, seconds) => `from ${sender ?? 'unknown'}, ${seconds} s left`,
  numberLabel: (name) => `Number on ${name}`,
  accept: 'Accept',
  deny: 'Deny',
  accepted: (number) => `Accepted: ${number}`,
  wrong: (left) => `Not accepted, ${left} tries left`,
  closed: 'Not accepted: closed',
  denied: 'Denied',
  paused: (seconds) => `Paused for ${seconds} s`,
  resume: 'Take requests again',
  full: 'The list is full',
  known: 'Paired already',
  gone: 'Gone',
  failed: 'Failed',
};

const two = [
  { request: 'aa', name: 'Fairphone', sender: '100.64.0.7', seconds: 250 },
  { request: 'bb', name: 'Tablet', sender: null, seconds: 100 },
];

interface Sent {
  path: string;
  body: Record<string, unknown> | null;
}

/** A hub that answers the list from `requests` and the next approval with `answers`. */
function hub(answers: [number, unknown][] = []) {
  const state = { requests: [...two], paused: null as number | null, status: 200, sent: [] as Sent[] };
  const reply = (status: number, doc: unknown) =>
    new Response(JSON.stringify(doc), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const path = String(url);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    state.sent.push({ path, body });
    if (path === '/api/devices/requests') {
      return reply(state.status, { requests: state.requests, paused_seconds: state.paused });
    }
    if (path === '/api/devices/requests/approve') {
      const [status, doc] = answers.shift() ?? [500, {}];
      return reply(status, doc);
    }
    if (path === '/api/devices/requests/resume') state.paused = null;
    if (path === '/api/devices/requests/deny') state.requests = state.requests.filter((r) => r.request !== body?.request);
    return reply(200, { status: 'ok' });
  };
  return { state, client: new HubClient(fetchFn as typeof fetch, '/api/testing') };
}

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
}

async function build(answers: [number, unknown][] = [], setup: (s: ReturnType<typeof hub>['state']) => void = () => {}) {
  const { state, client } = hub(answers);
  setup(state);
  const onpaired = vi.fn();
  app = mount(PairRequests, { target: document.body, props: { client, words, interval: 60_000, onpaired } });
  await settle();
  return { state, onpaired };
}

const fields = () => [...document.querySelectorAll<HTMLInputElement>('input')];
const status = () => document.querySelector('[role="status"]')!.textContent;
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;

async function type(field: HTMLInputElement, value: string): Promise<void> {
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.form!.requestSubmit();
  await settle();
}

describe('the pairing requests on the PC', () => {
  it('shows a field of its own for every request, named, and no number', async () => {
    await build();
    expect(fields()).toHaveLength(2);
    for (const field of fields()) {
      expect(field.getAttribute('inputmode')).toBe('numeric');
      expect(field.getAttribute('autocomplete')).toBe('off');
      expect(field.labels?.[0]?.textContent).toMatch(/^Number on (Fairphone|Tablet)$/);
    }
    expect(document.body.textContent).toContain('from 100.64.0.7, 250 s left');
    expect(document.body.textContent).not.toMatch(/\d{6}/);
  });

  it('sends the number as typed, keeps its leading zero, and says plainly what came of it', async () => {
    const { state, onpaired } = await build([
      [200, { status: 'wrong', left: 2 }],
      [200, { status: 'approved', number: '012345' }],
    ]);
    await type(fields()[0]!, '999999');
    expect(status()).toBe('Not accepted, 2 tries left');
    expect(document.body.textContent).not.toContain('999999');
    expect(fields()[0]!.value).toBe('');
    expect(onpaired).not.toHaveBeenCalled();

    await type(fields()[0]!, '012 345');
    expect(state.sent.filter((s) => s.path.endsWith('approve')).at(-1)?.body).toEqual({ request: 'aa', number: '012345' });
    expect(status()).toBe('Accepted: 012345');
    expect(onpaired).toHaveBeenCalledOnce();
  });

  it('sends nothing that is not six digits', async () => {
    const { state } = await build();
    await type(fields()[1]!, '12345');
    await type(fields()[1]!, '12345a');
    expect(state.sent.filter((s) => s.path.endsWith('approve'))).toHaveLength(0);
  });

  it('says why an approval did not go through', async () => {
    await build([[409, { error: { code: 'devices_full', message: 'full' } }]]);
    await type(fields()[0]!, '123456');
    expect(status()).toBe('The list is full');
  });

  it('denies, and lifts a pause', async () => {
    const { state } = await build([], (s) => (s.paused = 600));
    expect(document.body.textContent).toContain('Paused for 600 s');
    button('Take requests again').click();
    await settle();
    expect(document.body.textContent).not.toContain('Paused for');
    button('Deny').click();
    await settle();
    expect(state.sent.some((s) => s.path.endsWith('deny') && s.body?.request === 'aa')).toBe(true);
    expect(fields()).toHaveLength(1);
    expect(status()).toBe('Denied');
  });

  it('shows nothing where the hub has no such route for this page', async () => {
    for (const code of [403, 404]) {
      await build([], (s) => (s.status = code));
      expect(document.querySelector('section'), String(code)).toBeNull();
      await unmount(app!);
      app = undefined;
    }
  });
});

describe('the place of the message', () => {
  it('is never taken out of the accessibility tree, so that the first message is announced', () => {
    // jsdom applies no component styles: the rules themselves are read.
    const style = source.split('<style>')[1]!;
    expect(style).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });
});
