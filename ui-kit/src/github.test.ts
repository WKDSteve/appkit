// The part of the choice of a repository that needs no page: the address, the search and the problems.
import { describe, expect, it, vi } from 'vitest';
import hubProblems from '../../schemas/github-problems.json';
import cases from '../../schemas/repo-address.cases.json';
import { githubHubSource, githubPickerLabels, githubProblem, parseRepoAddress, searchRepos, type GithubRepo } from './github';
import { githubTexts, lookup } from './i18n';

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

describe('githubPickerLabels', () => {
  it('reads every text of both languages', () => {
    for (const lang of ['en', 'de'] as const) {
      const read = new Set<string>();
      githubPickerLabels((key) => {
        read.add(key);
        return lookup(githubTexts[lang], key);
      });
      expect([...read].sort()).toEqual(Object.keys(githubTexts[lang]).sort());
    }
  });
});
