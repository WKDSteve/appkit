// @vitest-environment jsdom
// Pairing without a code on the phone: the number beside where it goes, and after the approval two equal answers; only
// yes is a pairing.
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import source from './PairAsk.svelte?raw';
import PairAsk, { type PairAsker, type PairAskWords, type PairView } from './PairAsk.svelte';

const words: PairAskWords = {
  title: 'Ask to be paired',
  nameLabel: 'Name of this phone',
  ask: 'Ask',
  numberTitle: 'Type this on your PC',
  where: 'App, Settings, Devices',
  command: 'testing phone pending',
  cancel: 'Cancel',
  question: 'Did your PC accept this number?',
  yes: 'Yes',
  no: 'No',
  refused: 'Not paired. Remove the device on the PC.',
  denied: 'The PC said no.',
  gone: 'The request is over.',
  failed: 'Not reached.',
};

const open = { name: 'Fairphone', number: '012345' };

function asker(answers: PairView[] = [], kept: PairView = { state: 'none' }, taken = true) {
  const calls: string[] = [];
  const refuse: string[] = [];
  const it: PairAsker = {
    kept: async () => kept,
    ask: async (name, address) => {
      calls.push(address === undefined ? `ask ${name}` : `ask ${name} @ ${address}`);
      const kind = refuse.shift();
      if (kind) throw Object.assign(new Error(kind), { kind });
      return { state: 'waiting', ...open };
    },
    check: async () => {
      calls.push('check');
      return answers.shift() ?? { state: 'waiting', ...open };
    },
    confirm: async (yes, number) => {
      calls.push(`confirm ${yes} ${number}`);
      // Not taken: another question is open by now.
      if (!taken) kept = { state: 'confirm', name: 'Fairphone', number: '999999' };
      return taken;
    },
    cancel: async () => void calls.push('cancel'),
  };
  return { it, calls, refuse };
}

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

const address = {
  initial: '',
  label: 'Name of your PC',
  example: 'my-pc.tailnet.ts.net',
  hint: 'In the Tailscale app, in the list of devices.',
  bad: 'That is not a tailnet name.',
  unreachable: 'Nothing answers there.',
};

async function build(a: ReturnType<typeof asker>, field?: typeof address) {
  vi.useFakeTimers();
  const onpaired = vi.fn();
  app = mount(PairAsk, { target: document.body, props: { asker: a.it, words, interval: 1000, onpaired, name: 'Fairphone', address: field } });
  await tick();
  return onpaired;
}

const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;
const text = () => document.body.textContent ?? '';

describe('pairing without a code on the phone', () => {
  it('shows the number with its leading zero and where it goes, then asks the question', async () => {
    const a = asker([{ state: 'confirm', ...open }]);
    const onpaired = await build(a);
    button('Ask').closest('form')!.requestSubmit();
    await tick();
    expect(a.calls).toEqual(['ask Fairphone']);
    expect(text()).toContain('012 345');
    expect(text()).toContain('App, Settings, Devices');
    expect(text()).toContain('testing phone pending');

    await tick(1000);
    expect(text()).toContain('Did your PC accept this number?');
    expect(onpaired).not.toHaveBeenCalled();
    button('Yes').click();
    await tick();
    expect(a.calls.at(-1)).toBe('confirm true 012345');
    expect(onpaired).toHaveBeenCalledOnce();
  });

  it('asks for the PC name only when the app wants it, and tells a wrong one from one that does not answer', async () => {
    const a = asker();
    a.refuse.push('bad_address', 'unreachable');
    await build(a, { ...address, initial: 'old.example.ts.net' });
    const field = document.querySelector<HTMLInputElement>('input[placeholder="my-pc.tailnet.ts.net"]')!;
    expect(field.value).toBe('old.example.ts.net');
    for (const said of ['That is not a tailnet name.', 'Nothing answers there.']) {
      button('Ask').closest('form')!.requestSubmit();
      await tick();
      expect(text()).toContain(said);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      const described = field.getAttribute('aria-describedby')!.split(' ')[0]!;
      expect(document.getElementById(described)?.textContent).toBe(said);
      expect(document.activeElement).toBe(field);
    }
    button('Ask').closest('form')!.requestSubmit();
    await tick();
    expect(a.calls.at(-1)).toBe('ask Fairphone @ old.example.ts.net');
    expect(text()).toContain('012 345');
  });

  it('has no field for it without that', async () => {
    await build(asker());
    expect(document.querySelectorAll('input')).toHaveLength(1);
  });

  it('says after no what is left to do, and pairs nothing', async () => {
    const a = asker([], { state: 'confirm', ...open });
    const onpaired = await build(a);
    button('No').click();
    await tick();
    expect(a.calls).toEqual(['confirm false 012345']);
    expect(text()).toContain('Remove the device on the PC.');
    expect(onpaired).not.toHaveBeenCalled();
  });

  it('pairs nothing when the question shown is not the open one any more, and shows the open one', async () => {
    const a = asker([], { state: 'confirm', ...open }, false);
    const onpaired = await build(a);
    button('Yes').click();
    await tick();
    expect(onpaired).not.toHaveBeenCalled();
    expect(text()).toContain('999 999');
  });

  it('asks on only while a request waits, and says when the PC said no', async () => {
    const a = asker([{ state: 'denied' }], { state: 'waiting', ...open });
    await build(a);
    await tick();
    await tick(5000);
    expect(a.calls).toEqual(['check']);
    expect(text()).toContain('The PC said no.');
    expect(document.querySelector('input')).not.toBeNull();
  });
});

describe('the place of the message', () => {
  it('is never taken out of the accessibility tree, so that the first message is announced', () => {
    // jsdom applies no component styles: the rules themselves are read.
    const style = source.split('<style>')[1]!;
    expect(style).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });
});
