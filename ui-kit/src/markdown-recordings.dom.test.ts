// @vitest-environment jsdom
// A place in a recording drawn by Blocks/Inlines: a button that hands the file and the second to the page (which opens
// its player there). Without a way to play it the words stay words; axe finds nothing in both themes.
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Blocks from './Blocks.svelte';
import { parseMarkdown } from './markdown';

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
});

const TEXT = 'Agreed at [**05:12**](assets/videos/weekly.webm#t=312), see [the list](assets/a.mp3).\n\n- again [07:00](assets/videos/weekly.webm#t=420)';

function show(onrecording?: (file: string, start: number, event: MouseEvent) => void): void {
  const blocks = parseMarkdown(TEXT, { recordings: true });
  app = mount(Blocks, { target: document.body, props: { blocks, onrecording } });
  flushSync();
}

describe('a place in a recording drawn', () => {
  it('is a button with the words of the link, also inside a list', () => {
    show(() => {});
    const places = [...document.querySelectorAll<HTMLButtonElement>('button[data-recording]')];
    expect(places.map((b) => [b.dataset.recording, b.dataset.at, b.textContent, b.type])).toEqual([
      ['assets/videos/weekly.webm', '312', '05:12', 'button'],
      ['assets/a.mp3', '0', 'the list', 'button'],
      ['assets/videos/weekly.webm', '420', '07:00', 'button'],
    ]);
    expect(places[0]?.querySelector('strong')?.textContent).toBe('05:12');
    expect(document.querySelector('a')).toBeNull();
  });

  it('hands the file and the second to the page on a click', () => {
    const onrecording = vi.fn();
    show(onrecording);
    document.querySelectorAll<HTMLButtonElement>('button[data-recording]')[2]!.click();
    expect(onrecording).toHaveBeenCalledTimes(1);
    expect(onrecording.mock.calls[0]?.slice(0, 2)).toEqual(['assets/videos/weekly.webm', 420]);
  });

  it('stays its words where the page has no player', () => {
    show();
    expect(document.querySelector('button')).toBeNull();
    expect(document.querySelector('p')?.textContent).toBe('Agreed at 05:12, see the list.');
  });

  it('passes axe in both themes', async () => {
    show(() => {});
    for (const theme of ['light', 'dark'] as const) {
      document.documentElement.setAttribute('data-theme', theme);
      const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
      expect(result.violations.map((v) => v.id), theme).toEqual([]);
    }
  });
});
