// @vitest-environment jsdom
// "Affects": one chip per repo with its places under it, the three states of a place, the docmap button that only asks
// the app, and links out that are https only and never hand the local address on.
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import CodePlaces, { safeUrl, splitPlace, type CodePlace } from './CodePlaces.svelte';

const LABELS = {
  title: 'Affects',
  openDocmap: 'In docmap',
  openDocmapHint: 'Opens the place in the map of the repo.',
  github: 'GitHub',
  githubHint: 'The file on GitHub, in a new tab.',
  repoHint: 'The repo on GitHub, in a new tab.',
  stale: 'stale',
  staleHint: 'The map no longer names this place.',
  noMap: 'no map',
  noMapHint: 'The repo has no map yet: run :DocMap.',
};

const PLACES: CodePlace[] = [
  { place: 'lua/tasks_nvim/agent.lua#M.drop_job', repo: 'tasks.nvim', docmap: 'found', open: true, github: 'https://github.com/o/tasks.nvim/blob/HEAD/lua/tasks_nvim/agent.lua' },
  { place: 'appkit:crates/appkit-hub/src/guard.rs#with_page_capture', repo: 'appkit', docmap: 'stale', open: true },
  { place: 'tasks.nvim:lua/old.lua', repo: 'tasks.nvim', docmap: 'found', open: false },
  { place: 'docmap.nvim:', repo: 'docmap.nvim', docmap: 'no_map', open: false, github: 'javascript:alert(1)' },
];

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

function build(extra: Record<string, unknown> = {}): CodePlace[] {
  const opened: CodePlace[] = [];
  app = mount(CodePlaces, {
    target: document.body,
    props: {
      places: PLACES,
      repoLinks: { 'tasks.nvim': 'https://github.com/o/tasks.nvim', appkit: 'file:///E:/repos/appkit' },
      labels: LABELS,
      onopen: (p: CodePlace) => opened.push(p),
      ...extra,
    },
  });
  flushSync();
  return opened;
}

const repos = () => [...document.querySelectorAll('.repo')];
const rows = (repo: Element) => [...repo.querySelectorAll('li')];

describe('the places of a task', () => {
  it('is one group named by the app, with one chip per repo in the order the task names them first', () => {
    build();
    const group = document.querySelector('[role="group"]')!;
    expect(group.getAttribute('aria-label')).toBe('Affects');
    expect(repos().map((r) => r.querySelector('.chip')?.textContent)).toEqual(['tasks.nvim', 'appkit', 'docmap.nvim']);
    expect(rows(repos()[0]!).map((li) => li.querySelector('.where')?.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'lua/tasks_nvim/agent.lua #M.drop_job',
      'lua/old.lua',
    ]);
  });

  it('links the chip out in a new tab without the referrer, and only to https', () => {
    build();
    const [tasks, appkit] = repos();
    const link = tasks!.querySelector<HTMLAnchorElement>('a.chip')!;
    expect(link.href).toBe('https://github.com/o/tasks.nvim');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.getAttribute('data-hint')).toBe(LABELS.repoHint);
    expect(appkit!.querySelector('a.chip')).toBeNull();
    expect(appkit!.querySelector('span.chip')?.textContent).toBe('appkit');
  });

  it('shows the docmap button only for a found place the hub can open, and only asks the app', () => {
    const opened = build();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('button.act')];
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.type).toBe('button');
    expect(buttons[0]!.getAttribute('data-hint')).toBe(LABELS.openDocmapHint);
    buttons[0]!.click();
    expect(opened).toEqual([PLACES[0]]);
  });

  it('marks a stale place and a repo without a map, with their meaning for a screen reader', () => {
    build();
    const stale = repos()[1]!.querySelector('.state.stale')!;
    expect(stale.textContent).toBe(`stale: ${LABELS.staleHint}`);
    expect(stale.getAttribute('data-hint')).toBe(LABELS.staleHint);
    const noMap = repos()[2]!.querySelector('.state')!;
    expect(noMap.classList.contains('stale')).toBe(false);
    expect(noMap.textContent).toBe(`no map: ${LABELS.noMapHint}`);
    expect(repos()[1]!.querySelector('button')).toBeNull();
  });

  it('links a place to GitHub only with an https address', () => {
    build();
    const links = [...document.querySelectorAll<HTMLAnchorElement>('li a.act')];
    expect(links.map((a) => a.href)).toEqual(['https://github.com/o/tasks.nvim/blob/HEAD/lua/tasks_nvim/agent.lua']);
    expect(links[0]!.rel).toBe('noopener noreferrer');
    expect(document.body.innerHTML).not.toContain('javascript:');
  });

  it('keeps ids and paths away from a page translator', () => {
    build();
    for (const code of document.querySelectorAll('code, .chip')) expect(code.getAttribute('translate')).toBe('no');
  });

  it('draws nothing without places, and a place named twice twice', async () => {
    build({ places: [] });
    expect(document.querySelector('.code-places')).toBeNull();
    await unmount(app!);
    build({ places: [PLACES[2], PLACES[2]] });
    expect(rows(repos()[0]!)).toHaveLength(2);
  });
});

describe('splitPlace and safeUrl', () => {
  it('takes the repo off the place and splits the path from the name at the first #', () => {
    expect(splitPlace('appkit:a/b.rs#f', 'appkit')).toEqual({ path: 'a/b.rs', name: 'f' });
    expect(splitPlace('a/b.lua#M.x#y', 'r')).toEqual({ path: 'a/b.lua', name: 'M.x#y' });
    expect(splitPlace('other:a.rs', 'appkit')).toEqual({ path: 'other:a.rs', name: '' });
    expect(splitPlace('appkit:', 'appkit')).toEqual({ path: '', name: '' });
  });

  it('lets only an https address through', () => {
    expect(safeUrl('https://github.com/o/r')).toBe('https://github.com/o/r');
    expect(safeUrl('HTTPS://github.com/o/r')).toBe('HTTPS://github.com/o/r');
    for (const bad of [undefined, '', 'http://github.com', 'javascript:alert(1)', 'file:///E:/x', ' https://x', 'https://a b']) {
      expect(safeUrl(bad), String(bad)).toBeUndefined();
    }
  });
});
