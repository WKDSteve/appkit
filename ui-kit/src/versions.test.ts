// What an app is made of, as data and as a text: the comparison of an engine with its pin, the links, and what never
// gets into the text.
import { describe, expect, it } from 'vitest';
import { kitTexts, lookup } from './i18n';
import {
  commitUrl,
  dayOf,
  pinMatch,
  releaseOf,
  releaseUrl,
  shortCommit,
  versionsGroups,
  versionsLabels,
  versionsText,
  word,
  type Versions,
} from './versions';

const labels = versionsLabels((key) => lookup(kitTexts.en, key));
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const REPO = 'https://github.com/example/app';

const versions = (over: Partial<Versions> = {}): Versions => ({
  app: { name: 'demo-desktop', version: '1.2.3', commit: A, buildNumber: '512', date: '2026-11-01T12:00:00Z', channel: 'latest', tag: null, repo: REPO },
  parts: [{ name: 'appkit', version: 'v0.120.0', commit: B, repo: 'https://github.com/example/kit' }],
  engines: [{ name: 'demo.nvim', repo: 'https://github.com/example/engine', pinned: A, running: A.slice(0, 7), version: '0.4.0', runtime: 'Neovim 0.12.2' }],
  env: { variant: 'desktop', os: 'windows', arch: 'x86_64' },
  ...over,
});
const rowOf = (v: Versions, group: string, key: string) =>
  versionsGroups(v, labels)
    .find((g) => g.key === group)
    ?.rows.find((r) => r.key === key);

describe('pinMatch', () => {
  it('holds a short commit against a long one, in any case', () => {
    expect(pinMatch(A.slice(0, 7), A)).toBe(true);
    expect(pinMatch(A.toUpperCase(), A.slice(0, 12))).toBe(true);
    expect(pinMatch(B.slice(0, 7), A)).toBe(false);
  });

  it('says nothing when one of the two is missing or no commit', () => {
    for (const [running, pinned] of [[null, A], [A, null], ['unknown', A], [A, 'main'], ['abc', A], ['', '']] as const) {
      expect(pinMatch(running, pinned), `${running} ${pinned}`).toBeNull();
    }
  });
});

describe('a value', () => {
  it('is one short line', () => {
    expect(word('  1.2.3\n\tbeta\u202e ')).toBe('1.2.3 beta');
    expect(word('x'.repeat(300))).toHaveLength(120);
    expect(word('   ')).toBeNull();
    expect(word(undefined)).toBeNull();
  });

  it('that names a path of the machine is not shown', () => {
    for (const path of ['C:\\Users\\someone\\vault', 'c:/repos/x', '/home/someone/vault', '/Users/someone', '\\\\server\\share', 'built in D:\\a\\b']) {
      expect(word(path), path).toBeNull();
    }
    // What looks a little like one and is none.
    for (const fine of ['web+Lua5.4', 'Neovim 0.12.2', 'x86_64-pc-windows-msvc', 'linux/amd64', '2026-11-01T12:00:00Z', 'v1.2.3']) {
      expect(word(fine), fine).toBe(fine);
    }
  });

  it('that is a commit is cut to seven digits, a day to the day', () => {
    expect(shortCommit(A.toUpperCase())).toBe('aaaaaaa');
    expect(shortCommit('unknown')).toBe('unknown');
    expect(shortCommit(null)).toBeNull();
    expect(dayOf('2026-11-01T12:00:00Z')).toBe('2026-11-01');
    expect(dayOf('yesterday')).toBe('yesterday');
  });
});

describe('the links', () => {
  it('are made only of an https repository and a real commit', () => {
    expect(commitUrl(`${REPO}/`, A.toUpperCase())).toBe(`${REPO}/commit/${A}`);
    expect(commitUrl('http://github.com/example/app', A)).toBeNull();
    expect(commitUrl('javascript:alert(1)', A)).toBeNull();
    expect(commitUrl(REPO, '../../settings')).toBeNull();
    expect(commitUrl(null, A)).toBeNull();
  });

  it('to a release take the tag, else the channel, and no word that is neither', () => {
    expect(releaseUrl({ tag: 'v1.2.3', channel: 'latest', repo: REPO })).toBe(`${REPO}/releases/tag/v1.2.3`);
    expect(releaseUrl({ tag: null, channel: 'nightly', repo: REPO })).toBe(`${REPO}/releases/tag/nightly`);
    expect(releaseOf({ tag: null, channel: 'local' })).toBeNull();
    expect(releaseOf({ tag: '../../x', channel: null })).toBeNull();
    expect(releaseOf({ tag: 'v1/../x', channel: 'tag' })).toBeNull();
    expect(releaseUrl({ tag: 'v1.2.3', channel: null, repo: 'ftp://x' })).toBeNull();
  });
});

describe('the groups', () => {
  it('are the app, what it is built with, each engine, and where it runs', () => {
    const groups = versionsGroups(versions(), labels);
    expect(groups.map((g) => [g.key, g.heading])).toEqual([
      ['app', 'demo-desktop'],
      ['parts', 'Built with'],
      ['engine-0', 'demo.nvim'],
      ['env', 'Environment'],
    ]);
    expect(groups[0]?.rows.map((r) => [r.key, r.value, r.href])).toEqual([
      ['version', '1.2.3', null],
      ['commit', 'aaaaaaa', `${REPO}/commit/${A}`],
      ['build', '512', null],
      ['date', '2026-11-01', null],
      ['channel', 'latest', null],
      ['release', 'latest', `${REPO}/releases/tag/latest`],
    ]);
    expect(groups[1]?.rows[0]).toMatchObject({ label: 'appkit', value: 'v0.120.0 (bbbbbbb)', href: `https://github.com/example/kit/commit/${B}` });
    expect(groups[3]?.rows.map((r) => r.value)).toEqual(['Desktop app', 'windows x86_64']);
  });

  it('name no tag for a build that came from no release', () => {
    const local = versions({ app: { name: 'demo', version: '0.0.0', commit: null, date: null, channel: null, tag: null, repo: REPO } });
    expect(rowOf(local, 'app', 'release')).toMatchObject({ value: 'local build, from no release', href: null, code: false });
    expect(rowOf(local, 'app', 'channel')).toBeUndefined();
    expect(rowOf(local, 'app', 'commit')).toMatchObject({ value: 'unknown', href: null, code: false });
    // A build of a known commit that belongs to no release (a CI run) is not called local.
    const ci = versions({ app: { ...versions().app, channel: null, tag: null } });
    expect(rowOf(ci, 'app', 'release')).toMatchObject({ value: 'from no release', href: null, code: false });
    // A version release has a tag and no channel row.
    const tagged = versions({ app: { ...versions().app, channel: 'tag', tag: 'v1.2.3' } });
    expect(rowOf(tagged, 'app', 'release')?.value).toBe('v1.2.3');
    expect(rowOf(tagged, 'app', 'channel')).toBeUndefined();
  });

  it('say that the engine is the pinned one, that it is not, or neither', () => {
    const note = (running: string | null, problem?: string) =>
      versionsGroups(versions({ engines: [{ name: 'e', pinned: A, running, version: null, problem: problem ?? null }] }), labels)[2];
    expect(note(A)?.note).toEqual({ text: labels.same, state: 'same' });
    const other = note(B);
    expect(other?.note).toEqual({ text: labels.differs, state: 'differs' });
    expect(other?.rows[0]).toMatchObject({ value: 'bbbbbbb', state: 'differs' });
    expect(note('unknown')?.note).toBeUndefined();
    const none = note(null);
    expect(none?.note).toBeUndefined();
    expect(none?.rows[0]).toMatchObject({ value: 'no engine answers', code: false });
    expect(note(null, 'engine_timeout')?.rows[0]?.value).toBe('engine_timeout');
  });
});

describe('the text for a report', () => {
  it('has every value on a line of its own, the commits in full', () => {
    expect(versionsText(versions({ engines: [{ ...versions().engines[0]!, running: B }] }), labels)).toBe(
      [
        'demo-desktop',
        '  Version: 1.2.3',
        `  Commit: ${A}`,
        '  Build number: 512',
        '  Built on: 2026-11-01',
        '  Channel: latest',
        '  Release: latest',
        '',
        'Built with',
        `  appkit: v0.120.0 (${B})`,
        '',
        'demo.nvim',
        `  Running: ${B}`,
        `  Pinned: ${A}`,
        '  Version: 0.4.0',
        '  Runs in: Neovim 0.12.2',
        `  ${labels.differs}`,
        '',
        'Environment',
        '  Variant: Desktop app',
        '  System: windows x86_64',
      ].join('\n'),
    );
  });

  it('holds no path of the machine and no second line, whatever a value says', () => {
    const text = versionsText(
      versions({
        app: { name: 'demo\nInjected: line', version: 'C:\\Users\\someone\\app.exe', commit: '/home/someone/x', date: null, channel: null, tag: null },
        engines: [{ name: 'e', pinned: 'D:\\vault', running: null, version: '/Users/someone/nvim', runtime: 'C:/Program Files/Neovim', problem: 'cannot read C:\\Users\\someone\\vault' }],
        env: { variant: 'web', os: '/home/someone', arch: null },
      }),
      labels,
    );
    expect(text).not.toMatch(/someone|Users|home|[A-Z]:[\\/]/);
    expect(text.split('\n')[0]).toBe('demo Injected: line');
    expect(text).toContain('  Running: no engine answers');
    expect(text).toContain('  System: unknown');
  });
});

describe('the words', () => {
  it('are there in both languages, every one', () => {
    for (const lang of ['en', 'de'] as const) {
      const l = versionsLabels((key) => lookup(kitTexts[lang], key));
      for (const [name, text] of Object.entries(l)) expect(text.startsWith('kit.'), `${lang} ${name}`).toBe(false);
    }
  });
});
