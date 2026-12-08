// @vitest-environment jsdom
// "Affects": one group per repo with its chip and GitHub link, the places under it, the marks of a place the map no
// longer names (and, when the app wants it, of a repo without a map), the docmap button that only asks the app, and
// links that go to GitHub only and never hand the local address on.
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import CodePlaces, { byRepo, fileHref, placeLabel, repoHref, type CodePlace } from './CodePlaces.svelte';

const LABELS = {
  title: 'Affects',
  repo: (name: string) => `Repo ${name}`,
  github: 'GitHub',
  githubHint: 'Opens the repo on GitHub in a new tab',
  file: 'File',
  fileHint: 'Opens the file on GitHub in a new tab',
  docmap: 'In docmap',
  docmapHint: 'Opens the map of the repo at this place',
  stale: 'outdated',
  staleHint: 'The map no longer knows this place',
};

const T = 'https://github.com/o/tasks.nvim';
const PLACES: CodePlace[] = [
  { place: 'lua/agent.lua#M.drop_job', repo: 'tasks.nvim', path: 'lua/agent.lua', name: 'M.drop_job', docmap: 'found', open: true, github: T, github_file: `${T}/blob/HEAD/lua/agent.lua` },
  { place: 'appkit:src/guard.rs#capture', repo: 'appkit', path: 'src/guard.rs', name: 'capture', docmap: 'stale', open: true, github: 'javascript:alert(1)', github_file: 'file:///E:/repos/appkit/src/guard.rs' },
  { place: 'tasks.nvim:lua/old.lua', repo: 'tasks.nvim', path: 'lua/old.lua', docmap: 'found', open: false },
  { place: 'docmap.nvim:', repo: 'docmap.nvim', path: '', docmap: 'no_map', github: 'https://github.com/o/docmap.nvim', github_file: 'https://github.com/o/docmap.nvim' },
];

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

function build(extra: Record<string, unknown> = {}): string[] {
  const opened: string[] = [];
  app = mount(CodePlaces, {
    target: document.body,
    props: { places: PLACES, labels: LABELS, onopen: (p: string) => opened.push(p), ...extra },
  });
  flushSync();
  return opened;
}

const groups = () => [...document.querySelectorAll<HTMLElement>('[data-code-repo]')];

describe('the places of a task', () => {
  it('is a section with its heading and one named group per repo, in the order the task names them first', () => {
    build();
    const section = document.querySelector('section[data-code-places]')!;
    expect(section.getAttribute('aria-label')).toBe('Affects');
    expect(section.querySelector('h3')?.textContent).toBe('Affects');
    expect(groups().map((g) => [g.getAttribute('role'), g.getAttribute('aria-label'), g.querySelector('.chip')?.textContent])).toEqual([
      ['group', 'Repo tasks.nvim', 'tasks.nvim'],
      ['group', 'Repo appkit', 'appkit'],
      ['group', 'Repo docmap.nvim', 'docmap.nvim'],
    ]);
    expect([...groups()[0]!.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['lua/agent.lua#M.drop_job', 'lua/old.lua']);
    expect(groups()[2]!.querySelector('code')?.textContent).toBe('/');
  });

  it('links a repo and a file to GitHub in a new tab without the referrer, and nothing that is not GitHub', () => {
    build();
    const repoLink = groups()[0]!.querySelector<HTMLAnchorElement>('[data-code-github]')!;
    expect(repoLink.href).toBe(T);
    expect(repoLink.target).toBe('_blank');
    expect(repoLink.rel).toBe('noopener noreferrer');
    expect(repoLink.getAttribute('data-hint')).toBe(LABELS.githubHint);
    const files = [...document.querySelectorAll<HTMLAnchorElement>('[data-code-file]')];
    expect(files.map((a) => a.href)).toEqual([`${T}/blob/HEAD/lua/agent.lua`]);
    expect(files[0]!.rel).toBe('noopener noreferrer');
    expect(groups()[1]!.querySelector('a')).toBeNull();
    expect(document.body.innerHTML).not.toMatch(/javascript:|file:/);
  });

  it('gives the root of a repo no file link of its own (the repo link is that address)', () => {
    build();
    expect(groups()[2]!.querySelector('[data-code-file]')).toBeNull();
    expect(groups()[2]!.querySelector('[data-code-github]')).not.toBeNull();
  });

  it('shows the docmap button only where the hub can open the place, and only asks the app', () => {
    const opened = build();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-code-open]')];
    expect(buttons.map((b) => b.closest('li')?.getAttribute('data-code-place'))).toEqual(['lua/agent.lua#M.drop_job', 'appkit:src/guard.rs#capture']);
    expect(buttons[0]!.type).toBe('button');
    expect(buttons[0]!.getAttribute('data-hint')).toBe(LABELS.docmapHint);
    buttons[0]!.click();
    expect(opened).toEqual(['lua/agent.lua#M.drop_job']);
  });

  it('marks a stale place with a focusable mark whose hint says what it means', () => {
    build();
    const marks = [...document.querySelectorAll<HTMLElement>('[data-code-stale]')];
    expect(marks).toHaveLength(1);
    expect(marks[0]!.textContent).toBe('outdated');
    expect(marks[0]!.tabIndex).toBe(0);
    expect(marks[0]!.getAttribute('data-hint')).toBe(LABELS.staleHint);
  });

  it('marks a repo without a map only when the app gives the words for it', async () => {
    build();
    expect(document.querySelector('[data-code-no-map]')).toBeNull();
    await unmount(app!);
    build({ labels: { ...LABELS, noMap: 'no map', noMapHint: 'Run :DocMap in the repo' } });
    const mark = document.querySelector<HTMLElement>('[data-code-no-map]')!;
    expect(mark.textContent).toBe('no map');
    expect(mark.tabIndex).toBe(0);
    expect(mark.getAttribute('data-hint')).toBe('Run :DocMap in the repo');
  });

  it('keeps paths and repo names away from a page translator and shows a hidden character', async () => {
    build({ places: [{ place: 'a\u200b.lua', repo: 'r\u200b', path: 'a\u200b.lua', docmap: 'found' }] });
    expect(document.querySelector('.chip')?.getAttribute('translate')).toBe('no');
    expect(document.querySelector('code')?.getAttribute('translate')).toBe('no');
    expect(document.querySelector('code')?.textContent).toBe('a\u27e6U+200B\u27e7.lua');
    expect(document.querySelector('.chip')?.textContent).toBe('r\u27e6U+200B\u27e7');
  });

  it('draws nothing without places, and a place named twice twice', async () => {
    build({ places: [] });
    expect(document.querySelector('[data-code-places]')).toBeNull();
    await unmount(app!);
    build({ places: [PLACES[2], PLACES[2]] });
    expect(groups()[0]!.querySelectorAll('li')).toHaveLength(2);
  });
});

describe('the helpers of the places', () => {
  it('lets only an address of GitHub through, for a repo and for a file', () => {
    expect(repoHref(T)).toBe(T);
    expect(fileHref(`${T}/blob/HEAD/a/b%20c.lua`)).toBe(`${T}/blob/HEAD/a/b%20c.lua`);
    expect(fileHref(T)).toBe(T);
    for (const bad of [undefined, 1, '', 'http://github.com/o/r', 'https://github.com.evil.io/o/r', 'https://gitlab.com/o/r', 'javascript:alert(1)', `${T}/blob/main/a`]) {
      expect(repoHref(bad), String(bad)).toBeNull();
      expect(fileHref(bad), String(bad)).toBeNull();
    }
    expect(repoHref(`${T}/blob/HEAD/a`)).toBeNull();
    expect(fileHref(`${T}/blob/HEAD/a/../../x`)).toBeNull();
    expect(fileHref(`${T}/blob/HEAD/a/..`)).toBeNull();
  });

  it('lets no dot segment through, also not one written with %2e: the link would leave the repository', () => {
    // The URL parser reads %2e as a dot: four of these climb from <repo>/blob/HEAD to another repository on GitHub.
    for (const bad of [
      `${T}/blob/HEAD/%2e%2e/%2e%2e/%2e%2e/%2e%2e/evil/repo`,
      `${T}/blob/HEAD/a/%2E%2e/x`,
      `${T}/blob/HEAD/a/.%2e/x`,
      `${T}/blob/HEAD/a/%2e./x`,
      `${T}/blob/HEAD/a/./x`,
      `${T}/blob/HEAD/a/%2e`,
    ]) {
      expect(fileHref(bad), bad).toBeNull();
    }
    // A repository named `..` or `.` is GitHub's start page or the owner's.
    for (const bad of ['https://github.com/o/..', 'https://github.com/o/.']) {
      expect(repoHref(bad), bad).toBeNull();
      expect(fileHref(bad), bad).toBeNull();
    }
    // A dot inside a name stays a name.
    expect(fileHref(`${T}/blob/HEAD/a/.github/x.yml`)).toBe(`${T}/blob/HEAD/a/.github/x.yml`);
    expect(repoHref('https://github.com/o/a..b')).toBe('https://github.com/o/a..b');
  });

  it('groups by repo in the order named, and takes the first GitHub address of a repo that is one', () => {
    const groups = byRepo([
      { place: 'a', repo: 'x', path: 'a', docmap: 'found', github: 'bad' },
      { place: 'b', repo: 'y', path: 'b', docmap: 'found' },
      { place: 'c', repo: 'x', path: 'c', docmap: 'found', github: 'https://github.com/o/x' },
    ]);
    expect(groups.map((g) => [g.repo, g.github, g.places.map((p) => p.place)])).toEqual([
      ['x', 'https://github.com/o/x', ['a', 'c']],
      ['y', null, ['b']],
    ]);
  });

  it('reads a place as its path, / for the root, and the function behind #', () => {
    expect(placeLabel({ path: 'a/b.lua', name: 'M.f' })).toBe('a/b.lua#M.f');
    expect(placeLabel({ path: 'a/b.lua' })).toBe('a/b.lua');
    expect(placeLabel({ path: '', name: '' })).toBe('/');
  });
});
