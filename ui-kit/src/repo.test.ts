// The words-free part of the storage tab: what went wrong as one state with its next step, when a token runs out, and
// that every label has its text in both languages.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { kitTexts, lookup } from './i18n';
import { problemStep, repoPanelLabels, repoProblem, tokenDaysLeft, type RepoPanelLabels } from './repo';

const err = (kind: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(kind), { kind }, extra);

afterEach(() => vi.unstubAllGlobals());

describe('repoProblem', () => {
  it('turns each kind of GitHubError and WorkingCopyError into its own state', () => {
    expect(repoProblem(err('unreachable'))).toEqual({ kind: 'offline' });
    expect(repoProblem(err('timeout'))).toEqual({ kind: 'offline' });
    expect(repoProblem(err('rate-limited', { resetAt: 1_000 }))).toEqual({ kind: 'rate-limited', resetAt: 1_000 });
    expect(repoProblem(err('rate-limited'))).toEqual({ kind: 'rate-limited', resetAt: null });
    expect(repoProblem(err('unauthorized'))).toEqual({ kind: 'token-expired' });
    expect(repoProblem(err('forbidden'))).toEqual({ kind: 'token-forbidden' });
    expect(repoProblem(err('head-moved'))).toEqual({ kind: 'head-moved' });
    expect(repoProblem(err('conflicts'))).toEqual({ kind: 'conflicts' });
    expect(repoProblem(err('full'))).toEqual({ kind: 'full' });
    expect(repoProblem(err('not-found'))).toEqual({ kind: 'not-found' });
  });

  it('an error without a known kind is failed with its message, or offline when the browser is offline', () => {
    vi.stubGlobal('navigator', { onLine: true });
    expect(repoProblem(new TypeError('Failed to fetch'))).toEqual({ kind: 'failed', message: 'Failed to fetch' });
    expect(repoProblem('odd')).toEqual({ kind: 'failed', message: 'odd' });
    vi.stubGlobal('navigator', { onLine: false });
    expect(repoProblem(new TypeError('Failed to fetch'))).toEqual({ kind: 'offline' });
  });

  it('each state has its next step', () => {
    expect(problemStep({ kind: 'offline' })).toBe('retry');
    expect(problemStep({ kind: 'failed', message: 'x' })).toBe('retry');
    expect(problemStep({ kind: 'token-expired' })).toBe('renew');
    expect(problemStep({ kind: 'token-forbidden' })).toBe('renew');
    expect(problemStep({ kind: 'head-moved' })).toBe('pull');
    expect(problemStep({ kind: 'rate-limited', resetAt: null })).toBeNull();
    expect(problemStep({ kind: 'conflicts' })).toBeNull();
    expect(problemStep({ kind: 'full' })).toBeNull();
  });
});

describe('tokenDaysLeft', () => {
  const day = 86_400_000;
  it('counts whole days, 0 on the last day, negative once it ran out, null without an end', () => {
    expect(tokenDaysLeft({ login: 'a', expiresAt: 10 * day }, 0)).toBe(10);
    expect(tokenDaysLeft({ login: 'a', expiresAt: day - 1 }, 0)).toBe(0);
    expect(tokenDaysLeft({ login: 'a', expiresAt: 0 }, 1)).toBe(-1);
    expect(tokenDaysLeft({ login: 'a', expiresAt: null }, 0)).toBeNull();
  });
});

describe('repoPanelLabels', () => {
  it('every label has a text of its own in English and German', () => {
    for (const dict of [kitTexts.en, kitTexts.de]) {
      const labels: RepoPanelLabels = repoPanelLabels((key) => lookup(dict, key));
      const { picker, ...own } = labels;
      const { problems, ...window } = picker;
      for (const [name, text] of Object.entries({ ...own, ...window, ...problems })) {
        expect(text.startsWith('kit.'), `${name} has no text`).toBe(false);
      }
    }
  });
});
