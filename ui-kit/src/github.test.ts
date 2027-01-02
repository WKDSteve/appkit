// The part of the choice of a repository that needs no page: the address, the search and the problems.
import { describe, expect, it, vi } from 'vitest';
import hubProblems from '../../schemas/github-problems.json';
import cases from '../../schemas/repo-address.cases.json';
import { github } from '../../web-kit/src/github.js';
import {
  githubClientSource,
  githubHubSource,
  githubPhoneLabels,
  githubProblem,
  githubWebLabels,
  githubWebTokenLabels,
  parseRepoAddress,
  searchRepos,
  type GithubReader,
  type GithubRepo,
} from './github';
import { githubTexts, kitTexts, lookup } from './i18n';

describe('parseRepoAddress', () => {
  it('takes an address of github.com or account/repository, as the hub does', () => {
    expect(cases.good.length).toBeGreaterThan(5);
    for (const { text, repo } of cases.good) expect(parseRepoAddress(text), JSON.stringify(text)).toBe(repo);
  });

  it('takes nothing else, as the hub does', () => {
    expect(cases.bad.length).toBeGreaterThan(40);
    for (const text of cases.bad) expect(parseRepoAddress(text), JSON.stringify(text)).toBeNull();
    expect(parseRepoAddress(`${'a'.repeat(101)}/b`)).toBeNull();
    expect(parseRepoAddress(`a/${'a'.repeat(101)}`)).toBeNull();
  });
});

describe('searchRepos', () => {
  const repo = (name: string, description: string | null = null): GithubRepo => ({ name, private: false, description, changedAt: null });
  const repos = [repo('me/notes', 'my vault'), repo('me/Vault'), repo('team/site')];
  const names = (query: string) => searchRepos(repos, query).map((r) => r.name);

  it('finds every word in the name or the description, a name first', () => {
    expect(names('vault')).toEqual(['me/Vault', 'me/notes']);
    expect(names('ME vault')).toEqual(['me/Vault', 'me/notes']);
    expect(names('team vault')).toEqual([]);
  });

  it('without a word keeps the order', () => {
    expect(names('  ')).toEqual(['me/notes', 'me/Vault', 'team/site']);
  });
});

describe('githubHubSource', () => {
  const signal = () => new AbortController().signal;
  /** A hub with these answers to `github_job`, one after the other. */
  function hub(...ends: unknown[]) {
    const calls: [string, object][] = [];
    const chosen = vi.fn();
    const post = (route: string, body: object, ending?: AbortSignal): Promise<unknown> => {
      calls.push([route, body]);
      // As `fetch` does: a request that is given up fails, also when the hub has taken it.
      if (route === 'github_choose') return Promise.resolve().then(() => (ending?.throwIfAborted(), { job: 'j1' }));
      if (route !== 'github_job') return Promise.resolve({});
      if (ends.length > 0) return Promise.resolve(ends.shift());
      return new Promise((_, reject) => ending?.addEventListener('abort', () => reject(new Error('aborted'))));
    };
    return { calls, chosen, source: githubHubSource({ post, chosen, refusal: (word) => `sentence for ${word}` }) };
  }

  it('asks for the end of a choice until it comes and hands the answer to the app', async () => {
    const { calls, chosen, source } = hub({ state: 'working' }, { state: 'working' }, { state: 'done', name: 'notes' });
    expect(await source.choose('me/notes', 'clone', signal())).toEqual({ state: 'done' });
    expect(calls).toEqual([
      ['github_choose', { repo: 'me/notes', step: 'clone' }],
      ['github_job', { job: 'j1' }],
      ['github_job', { job: 'j1' }],
      ['github_job', { job: 'j1' }],
    ]);
    expect(chosen).toHaveBeenCalledExactlyOnceWith({ state: 'done', name: 'notes' });
  });

  it('knows the other ends', async () => {
    const end = (answer: object) => hub(answer).source.choose('me/notes', 'choose', signal());
    expect(await end({ state: 'existing', where: 'work/notes' })).toEqual({ state: 'existing', where: 'work/notes' });
    expect(await end({ state: 'cancelled' })).toEqual({ state: 'cancelled' });
    await expect(end({ state: 'failed', problem: 'taken' })).rejects.toMatchObject({ kind: 'taken' });
    await expect(end({ state: 'failed', problem: 'refused', reason: 'no_vault' })).rejects.toMatchObject({
      kind: 'refused',
      message: 'sentence for no_vault',
    });
    await expect(end({ state: 'something new' })).rejects.toThrow();
  });

  it('stops a choice that is given up, also while it starts', async () => {
    const late = hub();
    const giveUp = new AbortController();
    const choice = late.source.choose('me/notes', 'choose', giveUp.signal);
    await vi.waitFor(() => expect(late.calls.at(-1)?.[0]).toBe('github_job'));
    giveUp.abort();
    await expect(choice).rejects.toThrow();
    expect(late.calls.at(-1)).toEqual(['github_stop', { job: 'j1' }]);

    const early = hub();
    const at = new AbortController();
    const started = early.source.choose('me/notes', 'choose', at.signal);
    at.abort();
    await expect(started).rejects.toThrow();
    expect(early.calls.map(([route]) => route)).toEqual(['github_choose', 'github_stop']);
    expect(early.chosen).not.toHaveBeenCalled();
  });

  it('reads the account, and says why there is none', async () => {
    const post = (answer: unknown) => githubHubSource({ post: () => Promise.resolve(answer), chosen: () => undefined, refusal: String });
    const repos = [
      { name: 'me/notes', private: true, description: null, pushed_at: '2026-12-25T10:00:00Z' },
      { name: 'not a repository' },
      null,
    ];
    expect(await post({ login: 'me', repos, more: false }).account(signal())).toEqual({
      login: 'me',
      repos: [{ name: 'me/notes', private: true, description: null, changedAt: Date.UTC(2026, 11, 25, 10) }],
      more: false,
    });
    await expect(post({ problem: 'signed_out' }).account(signal())).rejects.toMatchObject({ kind: 'signed_out' });
  });
});

describe('githubHubSource, the sign-in', () => {
  /** A hub with these answers, one after the other; then it hangs until the request is given up. */
  function hub(...answers: unknown[]) {
    const calls: object[] = [];
    const post = (route: string, body: object, ending?: AbortSignal): Promise<unknown> => {
      calls.push({ route, ...body });
      if ((body as { step: string }).step === 'stop') return Promise.resolve({ ok: true });
      if (answers.length > 0) return Promise.resolve(answers.shift());
      return new Promise((_, reject) => ending?.addEventListener('abort', () => reject(new Error('aborted'))));
    };
    return { calls, source: githubHubSource({ post, chosen: () => undefined, refusal: String, signIn: true }) };
  }
  const started = { job: 'j1', code: '1A2B-3C4D' };

  it('is there only for an app that has the route', () => {
    expect(hub().source.signIn).toBeDefined();
    expect(githubHubSource({ post: async () => ({}), chosen: () => undefined, refusal: String }).signIn).toBeUndefined();
  });

  it('gives the code and asks for the end until it comes', async () => {
    const { calls, source } = hub(started, { state: 'working' }, { state: 'done' });
    const { code, done } = await source.signIn!(new AbortController().signal);
    expect(code).toBe('1A2B-3C4D');
    await done;
    expect(calls).toEqual([
      { route: 'github_sign_in', step: 'start' },
      { route: 'github_sign_in', step: 'wait', job: 'j1' },
      { route: 'github_sign_in', step: 'wait', job: 'j1' },
    ]);
  });

  it('hands on the problem of the hub, at the start and at the end', async () => {
    await expect(hub({ problem: 'offline' }).source.signIn!(new AbortController().signal)).rejects.toMatchObject({ kind: 'offline' });
    const { done } = await hub(started, { problem: 'failed' }).source.signIn!(new AbortController().signal);
    await expect(done).rejects.toMatchObject({ kind: 'failed' });
  });

  it('shows nothing that is no code', async () => {
    const { calls, source } = hub({ job: 'j1', code: 'https://example.com' });
    await expect(source.signIn!(new AbortController().signal)).rejects.toThrow();
    expect(calls.at(-1)).toEqual({ route: 'github_sign_in', step: 'stop', job: 'j1' });
  });

  it('given up, is stopped at the hub, also while it starts', async () => {
    const late = hub(started);
    const giveUp = new AbortController();
    const { done } = await late.source.signIn!(giveUp.signal);
    giveUp.abort();
    await expect(done).rejects.toThrow();
    expect(late.calls.at(-1)).toEqual({ route: 'github_sign_in', step: 'stop', job: 'j1' });

    const early = hub(started);
    const at = new AbortController();
    const begun = early.source.signIn!(at.signal);
    at.abort();
    await expect(begun).rejects.toThrow();
    expect(early.calls.map((c) => (c as { step: string }).step)).toEqual(['start', 'stop']);
  });
});

describe('githubProblem', () => {
  it('knows the words of the hub and of the client of a phone', () => {
    const of = (kind: string) => githubProblem(Object.assign(new Error('x'), { kind }));
    expect(of('no_gh')).toEqual({ problem: 'no_gh', reason: '' });
    expect(of('unreachable').problem).toBe('offline');
    expect(of('unauthorized').problem).toBe('signed_out');
    expect(of('something new').problem).toBe('failed');
    expect(of('toString').problem).toBe('failed');
    expect(githubProblem(null).problem).toBe('failed');
  });

  it('has a sentence for every word of the hub, in both languages', () => {
    expect(hubProblems.length).toBeGreaterThan(5);
    for (const word of hubProblems) {
      expect(githubProblem({ kind: word }).problem, word).toBe(word);
      for (const lang of ['en', 'de'] as const) expect(githubTexts[lang], lang).toHaveProperty([`kit.github.problem.${word}`]);
    }
  });

  it('hands on a text only when it is the reason of the app', () => {
    expect(githubProblem({ kind: 'refused', message: 'no vault' }).reason).toBe('no vault');
    expect(githubProblem({ kind: 'failed', message: 'inner words' }).reason).toBe('');
  });
});

describe('githubPickerLabels and githubPhoneLabels', () => {
  it('reads every text of both languages', () => {
    for (const lang of ['en', 'de'] as const) {
      const read = new Set<string>();
      // The labels of a phone are those of the picker with some of their own.
      githubPhoneLabels((key) => {
        read.add(key);
        return lookup(githubTexts[lang], key);
      });
      // Those of a page without a hub too.
      const web = (key: string) => {
        read.add(key);
        return lookup(kitTexts[lang], key);
      };
      const labels = githubWebLabels(web);
      expect(labels.problems.signed_out).toBe(githubTexts[lang]['kit.github.web.signed_out']);
      for (const text of Object.values(githubWebTokenLabels(web))) expect(text).not.toMatch(/^kit\./);
      for (const key of read) if (key.startsWith('kit.repo.')) read.delete(key);
      expect([...read].sort()).toEqual(Object.keys(githubTexts[lang]).sort());
    }
  });
});

describe('githubClientSource, a page that asks GitHub itself', () => {
  const TOKEN = 'github_pat_11MADEUPmadeupmadeup';
  const raw = (full_name: string) => ({ full_name, default_branch: 'main', private: true, description: 'd', pushed_at: '2027-01-01T00:00:00Z' });
  const signal = () => new AbortController().signal;
  /** The real client of web-kit against a GitHub in memory, so that both sides of the seam are held to each other. */
  function page(routes: Record<string, unknown>) {
    const urls: string[] = [];
    const fetch = (async (url: string) => {
      urls.push(url);
      const json = routes[new URL(url).pathname];
      if (typeof json === 'number') return new Response(JSON.stringify({ message: `no ${TOKEN}` }), { status: json });
      return json === undefined ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(json));
    }) as typeof globalThis.fetch;
    const chosen = vi.fn();
    const source = githubClientSource({ client: (s) => github({ token: TOKEN, fetch, signal: s }), chosen });
    return { source, chosen, urls };
  }
  const LIST = { '/user': { login: 'me' }, '/user/repos': [raw('me/vault'), raw('team/notes')] };

  it('gives the account and its repositories in the form of the picker', async () => {
    const { source } = page(LIST);
    const account = await source.account(signal());
    expect(account).toMatchObject({ login: 'me', more: false });
    expect(account.repos[0]).toEqual({ name: 'me/vault', private: true, description: 'd', changedAt: Date.UTC(2027, 0, 1) });
  });

  it('a repository of the list is chosen without another request, one typed is asked for first', async () => {
    const { source, chosen, urls } = page({ ...LIST, '/repos/other/thing': { ...raw('other/thing'), default_branch: 'dev' } });
    await source.account(signal());
    const before = urls.length;
    expect(await source.choose('ME/Vault', 'choose', signal())).toEqual({ state: 'done' });
    expect(chosen.mock.lastCall?.[0]).toMatchObject({ fullName: 'me/vault' });
    expect(urls).toHaveLength(before);
    await source.choose('other/thing', 'choose', signal());
    expect(chosen.mock.lastCall?.[0]).toMatchObject({ fullName: 'other/thing', defaultBranch: 'dev' });
  });

  it('one that does not exist is not chosen', async () => {
    const { source, chosen } = page(LIST);
    const error = await source.choose('me/none', 'choose', signal()).catch((e: unknown) => e);
    expect(githubProblem(error).problem).toBe('not_found');
    expect(chosen).not.toHaveBeenCalled();
  });

  it('without a token, or with one that ran out, nobody is signed in', async () => {
    const none = githubClientSource({ client: () => null, chosen: vi.fn() });
    expect(githubProblem(await none.account(signal()).catch((e: unknown) => e)).problem).toBe('signed_out');
    const { source } = page({ '/user': 401, '/user/repos': 401 });
    expect(githubProblem(await source.account(signal()).catch((e: unknown) => e)).problem).toBe('signed_out');
  });

  it('a list GitHub refuses is no missing repository', async () => {
    const { source } = page({ '/user': { login: 'me' }, '/user/repos': 403 });
    expect(githubProblem(await source.account(signal()).catch((e: unknown) => e)).problem).toBe('failed');
  });

  it('a choice the person gave up does not reach the app', async () => {
    const stop = new AbortController();
    const reader: GithubReader = {
      viewer: async () => ({ login: 'me' }),
      repoList: async () => ({ repos: [], more: false }),
      repo: async (fullName) => {
        stop.abort();
        return { fullName, private: false, defaultBranch: 'main', canPush: false, description: null, changedAt: null };
      },
    };
    const chosen = vi.fn();
    await expect(githubClientSource({ client: () => reader, chosen }).choose('a/b', 'choose', stop.signal)).rejects.toThrow();
    expect(chosen).not.toHaveBeenCalled();
  });

  it('the token is in no address and in no error', async () => {
    const { source, urls } = page({ '/user': 401, '/user/repos': 401 });
    const error = await source.account(signal()).catch((e: unknown) => e);
    expect(`${String(error)} ${JSON.stringify(error)} ${urls.join(' ')}`).not.toContain(TOKEN);
  });
});

describe('githubPhoneLabels', () => {
  it('names no program and no folder of a computer where a phone shows it', () => {
    for (const dict of [kitTexts.en, kitTexts.de]) {
      const labels = githubPhoneLabels((key) => lookup(dict, key));
      for (const text of [labels.empty, labels.working, labels.problems.signed_out, labels.problems.not_found]) {
        expect(text).not.toMatch(/^kit\.|gh auth|terminal|folder|Ordner/i);
      }
    }
  });
});
