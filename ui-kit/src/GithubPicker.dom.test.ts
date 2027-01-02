// @vitest-environment jsdom
// The choice of a GitHub repository: the list with its search and keys, the address, the question about a clone that is
// there, a stop, and every problem in words; axe in both themes.
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GithubPicker from './GithubPicker.svelte';
import { githubPickerLabels, type GithubAccount, type GithubOutcome, type GithubSource } from './github';
import { fill, kitTexts, lookup } from './i18n';

const labels = githubPickerLabels((key) => lookup(kitTexts.en, key));
const err = (kind: string, message = kind) => Object.assign(new Error(message), { kind });

// jsdom has a dialog but no modal: showModal() and close() only flip `open`.
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
});

const account = (over: Partial<GithubAccount> = {}): GithubAccount => ({
  login: 'me',
  repos: [
    { name: 'me/vault', private: true, description: 'my tasks', changedAt: 0 },
    { name: 'me/site', private: false, description: null, changedAt: null },
    { name: 'team/notes', private: true, description: null, changedAt: 0 },
  ],
  more: false,
  ...over,
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await tick();
  flushSync();
};

async function show(over: Partial<GithubSource> = {}) {
  const choose = vi.fn<GithubSource['choose']>(async () => ({ state: 'done' }));
  const onclose = vi.fn();
  const source: GithubSource = { account: async () => account(), choose, ...over };
  app = mount(GithubPicker, { target: document.body, props: { open: true, labels, source, formatDate: () => 'D', onclose } });
  flushSync();
  await settle();
  return { choose, onclose };
}

const rows = () => [...document.querySelectorAll<HTMLButtonElement>('ul.repos button')];
const names = () => rows().map((r) => r.querySelector('.name')?.textContent);
const search = () => document.querySelector<HTMLInputElement>('input[type="search"]')!;
const address = () => document.querySelector<HTMLInputElement>('input[type="url"]')!;
const text = () => document.querySelector('dialog')?.textContent ?? '';
const alertText = () => document.querySelector('[role="alert"]')?.textContent?.trim();
const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name);
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
async function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}
async function key(target: Element, name: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  await settle();
}
async function sendAddress(value: string) {
  await type(address(), value);
  address().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
}

describe('the list', () => {
  it('says who is signed in, shows the repositories and starts in the search', async () => {
    await show();
    expect(text()).toContain('Signed in as me');
    expect(names()).toEqual(['me/vault', 'me/site', 'team/notes']);
    expect(rows()[0]?.textContent).toContain('private');
    expect(rows()[1]?.textContent).not.toContain('private');
    expect(document.activeElement).toBe(search());
  });

  it('is narrowed by the search, and says when nothing is left', async () => {
    await show();
    await type(search(), 'tasks');
    expect(names()).toEqual(['me/vault']);
    await type(search(), 'nothing like it');
    expect(rows()).toHaveLength(0);
    expect(text()).toContain(labels.none);
  });

  it('draws a hundred of a long list and says that the search reaches the rest', async () => {
    const repos = Array.from({ length: 250 }, (_, i) => ({ name: `me/r${i}`, private: false, description: null, changedAt: null }));
    await show({ account: async () => account({ repos, more: true }) });
    expect(rows()).toHaveLength(100);
    expect(text()).toContain(fill(labels.more, { n: 100, all: 250 }));
    expect(text()).toContain(labels.listEnds);
    await type(search(), 'r249');
    expect(names()).toEqual(['me/r249']);
  });

  it('is walked by keys with one tab stop', async () => {
    await show();
    await key(search(), 'ArrowDown');
    expect(document.activeElement).toBe(rows()[0]);
    await key(rows()[0]!, 'End');
    expect(document.activeElement).toBe(rows()[2]);
    await key(rows()[2]!, 'ArrowDown');
    expect(document.activeElement).toBe(rows()[2]);
    expect(rows().filter((r) => r.tabIndex === 0)).toEqual([rows()[2]]);
    await key(rows()[2]!, 'Home');
    await key(rows()[0]!, 'ArrowUp');
    expect(document.activeElement).toBe(search());
  });

  it('hands the choice to the app and closes when it is done', async () => {
    const { choose, onclose } = await show();
    rows()[2]!.click();
    await settle();
    expect(choose).toHaveBeenCalledWith('team/notes', 'choose', expect.any(AbortSignal));
    expect(onclose).toHaveBeenCalledOnce();
  });
});

describe('the address', () => {
  it('reaches the app as account/repository', async () => {
    const { choose } = await show();
    await sendAddress('https://github.com/other/thing.git');
    expect(choose).toHaveBeenCalledWith('other/thing', 'choose', expect.any(AbortSignal));
  });

  it('of another host is refused at the field and goes nowhere', async () => {
    const { choose } = await show();
    await sendAddress('https://user:secret@example.com/a/b');
    expect(choose).not.toHaveBeenCalled();
    expect(address().getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(address().getAttribute('aria-describedby')!.split(' ')[1]!)?.textContent).toBe(labels.addressWrong);
    expect(document.activeElement).toBe(address());
    await type(address(), 'a');
    expect(address().hasAttribute('aria-invalid')).toBe(false);
  });

  it('works while nobody is signed in', async () => {
    const { choose } = await show({ account: () => Promise.reject(err('signed_out')) });
    expect(alertText()).toContain(labels.problems.signed_out);
    await sendAddress('other/thing');
    expect(choose).toHaveBeenCalledOnce();
  });
});

describe('a problem', () => {
  it('of the list has its words, and is asked again', async () => {
    const ask = vi.fn<GithubSource['account']>().mockRejectedValueOnce(err('offline')).mockResolvedValue(account());
    await show({ account: ask });
    expect(alertText()).toContain(labels.problems.offline);
    button(labels.retry).click();
    await settle();
    expect(alertText()).toBeUndefined();
    expect(rows()).toHaveLength(3);
  });

  it('of a choice is said over the list, which stays, with the focus where the person was', async () => {
    const { onclose } = await show({ choose: () => Promise.reject(err('refused', 'it holds no vault')) });
    await key(search(), 'ArrowDown');
    await key(rows()[0]!, 'ArrowDown');
    rows()[1]!.click();
    await settle();
    expect(alertText()).toBe('me/site was not taken: it holds no vault');
    expect(document.activeElement).toBe(rows()[1]);
    expect(onclose).not.toHaveBeenCalled();
  });

  it('names the folder that is taken', async () => {
    await show({ choose: () => Promise.reject(err('taken')) });
    rows()[0]!.click();
    await settle();
    expect(alertText()).toContain('something called vault');
  });

  it('is none when the person closed the dialog of the system', async () => {
    const { onclose } = await show({ choose: async () => ({ state: 'cancelled' }) });
    rows()[0]!.click();
    await settle();
    expect(alertText()).toBeUndefined();
    expect(rows()).toHaveLength(3);
    expect(onclose).not.toHaveBeenCalled();
  });
});

describe('signing in through the hub', () => {
  const signedOut = () => Promise.reject(err('signed_out'));
  /** A sign-in whose end the test decides. */
  function signing() {
    let end: { resolve: () => void; reject: (e: unknown) => void } | undefined;
    let signal: AbortSignal | undefined;
    const signIn = vi.fn<NonNullable<GithubSource['signIn']>>(async (s) => {
      signal = s;
      const done = new Promise<void>((resolve, reject) => (end = { resolve, reject }));
      return { code: '1A2B-3C4D', done };
    });
    return { signIn, end: () => end!, signal: () => signal! };
  }

  it('is offered while nobody is signed in, and shows the code beside the page of GitHub', async () => {
    const run = signing();
    const ask = vi.fn<GithubSource['account']>().mockImplementationOnce(signedOut).mockResolvedValue(account());
    await show({ account: ask, signIn: run.signIn });
    expect(alertText()).toBe(labels.signedOut);
    expect(run.signIn).not.toHaveBeenCalled();
    button(labels.signIn).click();
    await settle();
    expect(document.querySelector('.code')?.textContent).toBe('1A2B-3C4D');
    expect(document.activeElement).toBe(button(labels.copy));
    const link = [...document.querySelectorAll('a')].find((a) => a.textContent === labels.devicePage)!;
    expect(link.getAttribute('href')).toBe('https://github.com/login/device');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(text()).toContain(labels.codeWaiting);
    run.end().resolve();
    await settle();
    expect(rows()).toHaveLength(3);
    expect(document.querySelector('.code')).toBeNull();
  });

  it('copies the code', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    try {
      await show({ account: signedOut, signIn: signing().signIn });
      button(labels.signIn).click();
      await settle();
      button(labels.copy).click();
      await settle();
      expect(writeText).toHaveBeenCalledExactlyOnceWith('1A2B-3C4D');
      expect(button(labels.copied)).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says what went wrong and can be started again', async () => {
    const run = signing();
    await show({ account: signedOut, signIn: run.signIn });
    button(labels.signIn).click();
    await settle();
    run.end().reject(err('offline'));
    await settle();
    expect(document.querySelector('[data-problem="offline"][role="alert"]')?.textContent).toBe(labels.problems.offline);
    expect(document.activeElement).toBe(button(labels.signIn));
    button(labels.signIn).click();
    await settle();
    expect(run.signIn).toHaveBeenCalledTimes(2);
  });

  it('ends with Stop and with the picker', async () => {
    const run = signing();
    await show({ account: signedOut, signIn: run.signIn });
    button(labels.signIn).click();
    await settle();
    button(labels.stop).click();
    await settle();
    expect(run.signal().aborted).toBe(true);
    expect(document.querySelector('.code')).toBeNull();
    button(labels.signIn).click();
    await settle();
    expect(run.signal().aborted).toBe(false);
    document.querySelector('dialog')!.close();
    await settle();
    expect(run.signal().aborted).toBe(true);
  });

  it('is not offered for another problem, nor by a source without it', async () => {
    await show({ account: () => Promise.reject(err('offline')), signIn: signing().signIn });
    expect(() => button(labels.signIn)).toThrow();
    unmount(app!);
    await show({ account: signedOut });
    expect(() => button(labels.signIn)).toThrow();
    expect(alertText()).toContain(labels.problems.signed_out);
  });

  it.each(['light', 'dark'])('axe finds nothing in the code (%s)', async (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    await show({ account: signedOut, signIn: signing().signIn });
    button(labels.signIn).click();
    await settle();
    const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});

describe('a clone that is there', () => {
  const choose = () =>
    vi.fn<GithubSource['choose']>(async (_repo, step): Promise<GithubOutcome> => (step === 'choose' ? { state: 'existing', where: 'repos/vault' } : { state: 'done' }));

  it('is offered first, and taken', async () => {
    const asked = choose();
    const { onclose } = await show({ choose: asked });
    rows()[0]!.click();
    await settle();
    expect(text()).toContain('me/vault is already on this computer: repos/vault');
    expect(document.activeElement).toBe(button(labels.useExisting));
    button(labels.useExisting).click();
    await settle();
    expect(asked).toHaveBeenLastCalledWith('me/vault', 'existing', expect.any(AbortSignal));
    expect(onclose).toHaveBeenCalledOnce();
  });

  it('can be left for a new one, or for the list', async () => {
    const asked = choose();
    await show({ choose: asked });
    rows()[0]!.click();
    await settle();
    button(labels.back).click();
    await settle();
    expect(rows()).toHaveLength(3);
    rows()[0]!.click();
    await settle();
    button(labels.cloneAnew).click();
    await settle();
    expect(asked).toHaveBeenLastCalledWith('me/vault', 'clone', expect.any(AbortSignal));
  });
});

describe('what runs', () => {
  function slow() {
    let signal: AbortSignal | undefined;
    let finish: (outcome: GithubOutcome) => void = () => {};
    const choose: GithubSource['choose'] = (_repo, _step, s) => {
      signal = s;
      return new Promise((resolve) => (finish = resolve));
    };
    return { choose, signal: () => signal!, finish: (o: GithubOutcome) => finish(o) };
  }

  it('is said, and a stop ends it: its late answer counts for nothing', async () => {
    const run = slow();
    const { onclose } = await show({ choose: run.choose });
    rows()[0]!.click();
    await settle();
    expect(document.querySelector('.live')?.textContent).toContain('me/vault is being fetched');
    expect(rows()).toHaveLength(0);
    button(labels.stop).click();
    await settle();
    expect(run.signal().aborted).toBe(true);
    expect(rows()).toHaveLength(3);
    run.finish({ state: 'done' });
    await settle();
    expect(onclose).not.toHaveBeenCalled();
  });

  it('ends with the picker', async () => {
    const run = slow();
    const { onclose } = await show({ choose: run.choose });
    rows()[0]!.click();
    await settle();
    document.querySelector('dialog')!.close();
    await settle();
    expect(run.signal().aborted).toBe(true);
    expect(onclose).toHaveBeenCalledOnce();
  });
});

describe('axe', () => {
  const states: [string, Partial<GithubSource>, boolean][] = [
    ['the list', {}, false],
    ['nobody signed in', { account: () => Promise.reject(err('signed_out')) }, false],
    ['a refusal', { choose: () => Promise.reject(err('taken')) }, true],
    ['a clone that is there', { choose: async () => ({ state: 'existing', where: 'x' }) }, true],
    ['while it works', { choose: () => new Promise(() => {}) }, true],
  ];
  for (const theme of ['light', 'dark'] as const) {
    for (const [name, over, click] of states) {
      it(`finds nothing in ${name} (${theme})`, async () => {
        document.documentElement.setAttribute('data-theme', theme);
        await show(over);
        if (click) {
          rows()[0]!.click();
          await settle();
        }
        const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
        expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
      });
    }
  }
});
