// @vitest-environment jsdom
// The storage tab: the setup (folder, or token and repository), the states of what went wrong each with its next
// step, a conflict that blocks the commit until it is settled, and Disconnect behind a native dialog; axe in both themes.
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GithubClientRepo, GithubReader } from './github';
import RepoPanel from './RepoPanel.svelte';
import { kitTexts, lookup } from './i18n';
import { repoPanelLabels, type RepoActions, type RepoChange, type RepoInfo, type RepoToken } from './repo';

const labels = repoPanelLabels((key) => lookup(kitTexts.en, key));
const err = (kind: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(kind), { kind }, extra);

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

const choice = (fullName: string, over: Partial<GithubClientRepo> = {}): GithubClientRepo => ({
  fullName,
  private: true,
  defaultBranch: 'main',
  canPush: true,
  description: null,
  changedAt: null,
  ...over,
});
const reader = (over: Partial<GithubReader> = {}): GithubReader => ({
  viewer: async () => ({ login: 'me' }),
  repoList: async () => ({ repos: [choice('me/vault'), choice('me/notes', { defaultBranch: 'trunk', canPush: false })], more: false }),
  repo: async (name) => choice(name, { defaultBranch: 'dev' }),
  ...over,
});

function fakeActions(over: Partial<RepoActions> = {}): RepoActions & { calls: string[] } {
  const calls: string[] = [];
  const log =
    <T,>(name: string, value: T) =>
    async (...args: unknown[]): Promise<T> => {
      calls.push([name, ...args].join(' '));
      return value;
    };
  return {
    calls,
    pickFolder: log('pickFolder', undefined),
    saveToken: log('saveToken', { login: 'me', expiresAt: null } as RepoToken),
    github: async () => {
      calls.push('github');
      return reader();
    },
    load: log('load', undefined),
    pull: log('pull', { taken: ['a.md'], conflicts: [] }),
    commit: log('commit', 'abcdef1234567890'),
    resolve: log('resolve', undefined),
    forget: log('forget', undefined),
    ...over,
  };
}

const githubInfo = (conflicts: string[] = []): RepoInfo => ({
  source: { kind: 'github', repo: 'me/vault', branch: 'main' },
  readAt: 0,
  conflicts,
});

function build(props: {
  info: RepoInfo | null;
  actions: RepoActions;
  changes?: RepoChange[];
  token?: RepoToken | null;
  message?: string;
  canSend?: boolean;
}): void {
  app = mount(RepoPanel, {
    target: document.body,
    props: { labels, templateUrl: 'https://github.com/settings/personal-access-tokens/new?name=x', formatTime: () => 'T', formatDate: () => 'D', now: () => 0, ...props },
  });
  flushSync();
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await tick();
  flushSync();
};
const button = (text: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button ${text}`);
  return found;
};
const picker = (): HTMLDialogElement => document.querySelector<HTMLDialogElement>('dialog.github')!;
const row = (name: string): HTMLButtonElement =>
  [...picker().querySelectorAll<HTMLButtonElement>('.repos button')].find((b) => b.querySelector('.name')?.textContent === name)!;
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
};

async function violations(theme: 'light' | 'dark'): Promise<string[]> {
  document.documentElement.setAttribute('data-theme', theme);
  const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

describe('the setup', () => {
  it('picks a folder through the app', async () => {
    const actions = fakeActions();
    build({ info: null, actions });
    button(labels.pickFolder).click();
    await settle();
    expect(actions.calls).toEqual(['pickFolder']);
  });

  it('without a folder picker there is no folder button', () => {
    build({ info: null, actions: fakeActions({ pickFolder: undefined }) });
    expect(() => button(labels.pickFolder)).toThrow();
  });

  it('Load from GitHub: sign in opens the template page apart, the token field says where it stays, then a repository is loaded', async () => {
    const actions = fakeActions();
    build({ info: null, actions });
    button(labels.fromGithub).click();
    flushSync();
    const signIn = [...document.querySelectorAll('a')].find((a) => a.textContent === labels.signIn)!;
    expect(signIn.getAttribute('href')).toContain('personal-access-tokens/new');
    expect(signIn.target).toBe('_blank');
    expect(signIn.rel).toBe('noopener noreferrer');
    const field = document.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(field.getAttribute('autocapitalize')).toBe('none');
    expect(field.getAttribute('spellcheck')).toBe('false');
    const where = document.getElementById(field.getAttribute('aria-describedby')!)!;
    expect(where.textContent).toContain(labels.tokenWhere);
    expect(where.querySelector('a')?.getAttribute('href')).toBe('https://github.com/settings/personal-access-tokens');

    const show = button(labels.showToken);
    show.click();
    flushSync();
    expect(show.getAttribute('aria-pressed')).toBe('true');
    expect(field.type).toBe('text');

    type(field, '  github_pat_x  ');
    field.form!.requestSubmit();
    await settle();
    expect(actions.calls).toEqual(['saveToken github_pat_x', 'github']);
    expect(document.querySelector('input[type="password"]')).toBeNull();

    expect(picker().open).toBe(true);
    row('me/notes').click();
    await settle();
    expect(picker().open).toBe(false);
    const form = document.querySelector<HTMLFormElement>('.repo-load')!;
    expect(form.textContent).toContain('me/notes');
    expect(form.querySelector('input')!.value).toBe('trunk');
    expect(form.textContent).toContain(labels.readOnly);
    expect(document.activeElement).toBe(button(labels.load));
    form.requestSubmit();
    await settle();
    expect(actions.calls.at(-1)).toBe('load me/notes trunk');
  });

  it('a repository typed as an address is asked for at GitHub and brings its own branch', async () => {
    const actions = fakeActions();
    build({ info: null, actions, token: { login: 'me', expiresAt: null } });
    button(labels.fromGithub).click();
    await settle();
    const address = picker().querySelector<HTMLInputElement>('input[type="url"]')!;
    type(address, 'https://github.com/other/thing');
    address.form!.requestSubmit();
    await settle();
    button(labels.load).click();
    await settle();
    expect(actions.calls.at(-1)).toBe('load other/thing dev');
  });

  it('a token that ran out while the list is read: New token leads to the token field', async () => {
    const actions = fakeActions({ github: () => reader({ viewer: async () => Promise.reject(err('unauthorized')) }) });
    build({ info: null, actions, token: { login: 'me', expiresAt: null } });
    button(labels.fromGithub).click();
    await settle();
    const alert = picker().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain(labels.picker.problems.signed_out);
    expect(alert.textContent).not.toContain('gh auth');
    [...picker().querySelectorAll('button')].find((b) => b.textContent === labels.renew)!.click();
    await settle();
    expect(picker().open).toBe(false);
    expect(document.querySelector('input[type="password"]')).not.toBeNull();
  });

  it('has no accessibility finding with the window open and with a repository chosen', async () => {
    build({ info: null, actions: fakeActions(), token: { login: 'me', expiresAt: null } });
    button(labels.fromGithub).click();
    await settle();
    expect(await violations('light')).toEqual([]);
    row('me/vault').click();
    await settle();
    expect(await violations('dark')).toEqual([]);
  });

  it('with a token already kept, Load from GitHub lists the repositories at once', async () => {
    const actions = fakeActions();
    build({ info: null, actions, token: { login: 'me', expiresAt: null } });
    button(labels.fromGithub).click();
    await settle();
    expect(actions.calls).toEqual(['github']);
    expect(row('me/vault')).toBeDefined();
  });
});

describe('what went wrong, each with its next step', () => {
  it('no network: its own words and Try again runs the same action again', async () => {
    let fail = true;
    const actions = fakeActions({
      pull: async () => {
        if (fail) throw err('unreachable');
        return { taken: [], conflicts: [] };
      },
    });
    build({ info: githubInfo(), actions });
    button(labels.pull).click();
    await settle();
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.getAttribute('data-problem')).toBe('offline');
    expect(alert.textContent).toContain(labels.offline);
    fail = false;
    button(labels.retry).click();
    await settle();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.querySelector('[role="status"]')!.textContent).toBe(labels.upToDate);
  });

  it('rate limit: says when, and offers no button that would only hit the limit again', async () => {
    build({ info: githubInfo(), actions: fakeActions({ pull: async () => Promise.reject(err('rate-limited', { resetAt: 5 })) }) });
    button(labels.pull).click();
    await settle();
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("GitHub's limit is reached. Try again after T.");
    expect(alert.querySelector('button')).toBeNull();
  });

  it('a token that ran out: New token opens the token field', async () => {
    build({ info: githubInfo(), changes: [{ path: 'a.md', kind: 'modified' }], message: 'm', actions: fakeActions({ commit: async () => Promise.reject(err('unauthorized')) }) });
    button(labels.send).click();
    await settle();
    expect(document.querySelector('[role="alert"]')!.getAttribute('data-problem')).toBe('token-expired');
    document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    flushSync();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.querySelector('input[type="password"]')).not.toBeNull();
  });

  it('a branch that moved: the next step is Get from GitHub', async () => {
    const actions = fakeActions({ commit: async () => Promise.reject(err('head-moved')) });
    build({ info: githubInfo(), changes: [{ path: 'a.md', kind: 'modified' }], message: 'm', actions });
    button(labels.send).click();
    await settle();
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain(labels.headMoved);
    alert.querySelector('button')!.click();
    await settle();
    expect(actions.calls).toEqual(['pull']);
  });
});

describe('the copy of a repository', () => {
  it('shows where it comes from, the changes, and sends with the proposed message or the one typed', async () => {
    const actions = fakeActions();
    build({
      info: githubInfo(),
      changes: [
        { path: 'work/a.md', kind: 'added' },
        { path: 'work/b.md', kind: 'deleted' },
      ],
      message: 'tasks(mobile): new a',
      actions,
    });
    expect(document.body.textContent).toContain('me/vault @ main');
    expect(document.body.textContent).toContain('As of T');
    expect([...document.querySelectorAll('.repo-changes li')].map((li) => li.textContent?.trim())).toEqual(['work/a.md new', 'work/b.md deleted']);
    const text = document.querySelector('textarea')!;
    expect(text.value).toBe('tasks(mobile): new a');
    type(text, 'my words');
    button(labels.send).click();
    await settle();
    expect(actions.calls).toEqual(['commit my words']);
    expect(document.querySelector('[role="status"]')!.textContent).toBe('Sent as abcdef1.');
  });

  it('nothing changed: no commit', () => {
    build({ info: githubInfo(), actions: fakeActions() });
    expect(button(labels.send).disabled).toBe(true);
    expect(document.body.textContent).toContain(labels.noChanges);
  });

  it('a conflict: nothing is sent before a choice for the file, and each choice goes to the app', async () => {
    const actions = fakeActions();
    build({ info: githubInfo(['work/a.md']), changes: [{ path: 'work/a.md', kind: 'modified' }], message: 'm', actions });
    expect(button(labels.send).disabled).toBe(true);
    expect(document.body.textContent).toContain(labels.mustSettle);
    const group = document.querySelector('[role="group"][aria-label="work/a.md"]')!;
    const [mine, theirs] = group.querySelectorAll('button');
    mine!.click();
    await settle();
    theirs!.click();
    await settle();
    expect(actions.calls).toEqual(['resolve work/a.md mine', 'resolve work/a.md theirs']);
  });

  it('an app that only reads has no commit and no message', () => {
    build({ info: githubInfo(), changes: [{ path: 'a.md', kind: 'added' }], canSend: false, actions: fakeActions() });
    expect(() => button(labels.send)).toThrow();
    expect(document.querySelector('textarea')).toBeNull();
    expect(button(labels.pull)).toBeTruthy();
  });

  it('the token: who, when it runs out, and soon is marked', () => {
    build({ info: githubInfo(), token: { login: 'me', expiresAt: 3 * 86_400_000 }, actions: fakeActions() });
    const line = document.querySelector('.repo-token-state')!;
    expect(line.textContent).toContain('Token of me runs out in 3 days, on D');
    expect(line.classList.contains('repo-soon')).toBe(true);
  });
});

describe('a tap on a change shows its lines', () => {
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
  const sides = (before: string | null, after: string | null) => async () => ({
    before: before === null ? null : bytes(before),
    after: after === null ? null : bytes(after),
  });
  const open = async (versions: RepoActions['versions'], kind: RepoChange['kind'] = 'modified'): Promise<HTMLButtonElement> => {
    build({ info: githubInfo(), changes: [{ path: 'a.md', kind }], actions: fakeActions({ versions }) });
    const row = document.querySelector<HTMLButtonElement>('.repo-changes button')!;
    row.click();
    await settle();
    return row;
  };
  const rows = (): string[] =>
    [...document.querySelectorAll('.repo-diff li')].map((li) => `${li.getAttribute('data-op')} ${li.lastElementChild?.textContent ?? ''}`);

  it('added and removed lines carry a sign and a word, and a second tap closes them', async () => {
    const row = await open(sides('one\ntwo\nthree\n', 'one\n2\nthree\n'));
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(rows()).toEqual(['same one', 'del two', 'add 2', 'same three']);
    const removed = document.querySelector('.repo-diff li[data-op="del"]')!;
    expect(removed.querySelector('.repo-sign')!.textContent).toBe('−');
    expect(removed.textContent).toContain(labels.diffRemoved);
    expect(document.querySelector('.repo-diff li[data-op="add"]')!.textContent).toContain(labels.diffAdded);
    row.click();
    flushSync();
    expect(document.querySelector('.repo-diff')).toBeNull();
    expect(row.getAttribute('aria-expanded')).toBe('false');
  });

  it('a new and a deleted file are shown whole; a hidden character is made visible', async () => {
    await open(sides(null, 'x\u202E\ny\n'), 'added');
    expect(rows()).toEqual(['add x⟦U+202E⟧', 'add y']);
    await unmount(app!);
    app = undefined;
    document.body.innerHTML = '';
    await open(sides('p\nq\n', null), 'deleted');
    expect(rows()).toEqual(['del p', 'del q']);
  });

  for (const kind of ['unreachable', 'not-stored']) {
    it(`without the version read (${kind}) it says so in its own words, not as a failure`, async () => {
      await open(async () => Promise.reject(err(kind)));
      expect(document.body.textContent).toContain(labels.diffOffline);
      expect(document.querySelector('[role="alert"]')).toBeNull();
    });
  }

  it('another failure is a problem with its next step', async () => {
    await open(async () => Promise.reject(err('unauthorized')));
    expect(document.querySelector('[role="alert"]')!.getAttribute('data-problem')).toBe('token-expired');
    expect(document.querySelector('.repo-diff')).toBeNull();
  });

  it('bytes that are no text are not shown', async () => {
    await open(async () => ({ before: new Uint8Array([0xff, 0]), after: bytes('x') }));
    expect(document.body.textContent).toContain(labels.diffBinary);
  });

  for (const theme of ['light', 'dark'] as const) {
    it(`axe finds nothing with a change open, in the ${theme} theme`, async () => {
      await open(sides('one\n', 'two\n'));
      expect(await violations(theme)).toEqual([]);
    });
  }
});

describe('Disconnect and delete', () => {
  it('asks in a native modal dialog; Cancel and Escape delete nothing, Delete does', async () => {
    const actions = fakeActions();
    build({ info: githubInfo(), changes: [{ path: 'a.md', kind: 'added' }], actions });
    const dialog = document.querySelector('dialog')!;
    const showModal = vi.spyOn(dialog, 'showModal');
    button(labels.forget).click();
    expect(showModal).toHaveBeenCalled();
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('closedby')).toBe('closerequest');
    expect(dialog.textContent).toContain('1 changes were not sent');
    expect(dialog.querySelector('button')!.textContent).toBe(labels.cancel);

    button(labels.cancel).click();
    await settle();
    expect(dialog.open).toBe(false);
    button(labels.forget).click();
    dialog.close(); // Escape or the back gesture end in the same close event
    await settle();
    expect(actions.calls).toEqual([]);

    button(labels.forget).click();
    button(labels.forgetConfirm).click();
    await settle();
    expect(actions.calls).toEqual(['forget']);
  });
});

describe('axe', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`finds nothing in the setup with the token field, in the ${theme} theme`, async () => {
      build({ info: null, actions: fakeActions() });
      button(labels.fromGithub).click();
      flushSync();
      expect(await violations(theme)).toEqual([]);
    });

    it(`finds nothing in a copy with a conflict, a problem and the dialog open, in the ${theme} theme`, async () => {
      build({
        info: githubInfo(['a.md']),
        changes: [{ path: 'a.md', kind: 'modified' }],
        token: { login: 'me', expiresAt: null },
        actions: fakeActions({ pull: async () => Promise.reject(err('unreachable')) }),
      });
      button(labels.pull).click();
      await settle();
      button(labels.forget).click();
      flushSync();
      expect(await violations(theme)).toEqual([]);
    });
  }
});

describe('a folder without a repository', () => {
  it('has no commit and no pull, writes back to a folder, and says on Disconnect that the folder stays as it was', async () => {
    const calls: string[] = [];
    const actions = fakeActions({ exportFolder: async () => void calls.push('export') });
    build({ info: { source: { kind: 'folder', name: 'vault' }, readAt: null, conflicts: [] }, actions });
    expect(document.body.textContent).toContain('Only on this phone: vault');
    expect(() => button(labels.send)).toThrow();
    expect(() => button(labels.pull)).toThrow();
    button(labels.exportFolder).click();
    await settle();
    expect(calls).toEqual(['export']);
    expect(document.querySelector('[role="status"]')!.textContent).toBe(labels.exported);
    button(labels.forget).click();
    const dialog = document.querySelector('dialog')!;
    expect(dialog.textContent).toContain(labels.forgetBodyFolder);
    expect(dialog.textContent).not.toContain(labels.forgetBody);
  });
});
