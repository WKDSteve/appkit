// @vitest-environment jsdom
// The panel "Versions": the pins and what answers, the links, the copy and what it says, and axe in both themes.
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import VersionsPanel from './VersionsPanel.svelte';
import { kitTexts, lookup } from './i18n';
import { versionsLabels, versionsText, type Versions } from './versions';

const labels = versionsLabels((key) => lookup(kitTexts.en, key));
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const versions = (running: string | null): Versions => ({
  app: { name: 'demo-desktop', version: '1.2.3', commit: A, date: '2026-11-01T12:00:00Z', channel: 'latest', tag: null, repo: 'https://github.com/example/app' },
  parts: [{ name: 'appkit', version: 'v0.120.0', commit: B, repo: 'http://not-https.example/kit' }],
  engines: [{ name: 'demo.nvim', repo: 'https://github.com/example/engine', pinned: A, running, version: '0.4.0', runtime: 'Neovim 0.12.2' }],
  env: { variant: 'desktop', os: 'windows', arch: 'x86_64' },
});

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
  vi.useRealTimers();
});

function show(v: Versions, write?: (text: string) => Promise<void>, level?: 2 | 3) {
  app = mount(VersionsPanel, { target: document.body, props: { versions: v, labels, ...(write ? { write } : {}), ...(level ? { level } : {}) } });
  flushSync();
}
const row = (group: string, key: string) => document.querySelector(`[data-group="${group}"] [data-row="${key}"]`) as HTMLElement;
const said = () => document.querySelector('[role="status"]') as HTMLElement;
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  flushSync();
};

describe('VersionsPanel', () => {
  it('shows the commit the lock file pins beside the one that answers, and says they are the same', () => {
    show(versions(A.slice(0, 7)));
    expect(row('engine-0', 'pinned').querySelector('dd')?.textContent?.trim()).toBe('aaaaaaa');
    expect(row('engine-0', 'running').querySelector('dd')?.textContent?.trim()).toBe('aaaaaaa');
    expect(row('engine-0', 'running').dataset['state']).toBeUndefined();
    const note = document.querySelector('[data-group="engine-0"] .kit-versions-note') as HTMLElement;
    expect(note.dataset['state']).toBe('same');
    expect(note.textContent).toContain(labels.same);
  });

  it('marks an engine that is not the pinned one, in words and not by colour alone', () => {
    show(versions(B));
    expect(row('engine-0', 'running').dataset['state']).toBe('differs');
    const note = document.querySelector('[data-group="engine-0"] .kit-versions-note') as HTMLElement;
    expect(note.dataset['state']).toBe('differs');
    expect(note.textContent).toContain(labels.differs);
  });

  it('links a commit and the release to an https repository only, in a new tab', () => {
    show(versions(A));
    const links = [...document.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.target, a.rel]);
    expect(links).toEqual([
      [`https://github.com/example/app/commit/${A}`, '_blank', 'noopener noreferrer'],
      ['https://github.com/example/app/releases/tag/latest', '_blank', 'noopener noreferrer'],
      [`https://github.com/example/engine/commit/${A}`, '_blank', 'noopener noreferrer'],
      [`https://github.com/example/engine/commit/${A}`, '_blank', 'noopener noreferrer'],
    ]);
    // The part's repository is not https: its commit is text.
    expect(row('parts', 'part-0').querySelector('a')).toBeNull();
    expect(row('parts', 'part-0').querySelector('code')?.textContent).toBe('v0.120.0 (bbbbbbb)');
  });

  it('copies the text of the report and says so, then takes the words away', async () => {
    vi.useFakeTimers();
    const write = vi.fn(async (_text: string) => {});
    show(versions(A), write);
    expect(said().textContent).toBe('');
    (document.querySelector('[data-versions-copy]') as HTMLButtonElement).click();
    await settle();
    expect(write).toHaveBeenCalledWith(versionsText(versions(A), labels));
    expect(said().textContent).toBe('Copied');
    // A second copy is said again: the same words would not be read out twice.
    (document.querySelector('[data-versions-copy]') as HTMLButtonElement).click();
    await settle();
    expect(said().textContent).not.toBe('Copied');
    expect(said().textContent?.trim()).toBe('Copied');
    vi.advanceTimersByTime(3000);
    flushSync();
    expect(said().textContent).toBe('');
  });

  it('says that the copy failed, and keeps the button', async () => {
    show(versions(A), async () => {
      throw new Error('no clipboard');
    });
    const button = document.querySelector('[data-versions-copy]') as HTMLButtonElement;
    button.click();
    await settle();
    expect(said().textContent).toBe('Could not copy');
    expect(said().hasAttribute('data-failed')).toBe(true);
    expect(button.disabled).toBe(false);
  });

  it('has its headings one level down inside a dialog', () => {
    show(versions(A), undefined, 3);
    expect(document.querySelector('h3')?.textContent).toBe('Versions');
    expect([...document.querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['demo-desktop', 'Built with', 'demo.nvim', 'Environment']);
    expect(document.querySelector('h2')).toBeNull();
  });

  it('is sound for axe in both themes, with an engine that differs', async () => {
    show(versions(B));
    for (const theme of ['light', 'dark'] as const) {
      document.documentElement.setAttribute('data-theme', theme);
      const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
      expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), theme).toEqual([]);
    }
  });
});
