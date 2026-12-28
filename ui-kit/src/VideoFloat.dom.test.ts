// @vitest-environment jsdom
// The player over the page: it opens at the second it is given, its keys act once and stay in it, the chapters lead
// and say which one runs, and closing gives the focus back. jsdom plays nothing and has no layout: the recording is a
// video element whose time and length the test sets, and how the keys meet the browser's own handling of a focused
// video is shown in a real browser (the apps' browser tests).
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VideoFloat from './VideoFloat.svelte';
import type { Chapter } from './video-time';

const labels = {
  close: 'Close',
  chapters: 'Chapters',
  noChapters: 'No chapters yet',
  insertStamp: 'Insert time',
  insertStampHint: 'Writes a link to this second',
  chapterHere: 'Chapter here',
  chapterHereHint: 'A chapter from this second',
  loading: 'Reading the recording',
  loadingPercent: 'Reading the recording: {percent} %',
  position: 'Position',
  nowChapter: 'Chapter: {title}',
  ownWindow: 'Own window',
  ownWindowHint: 'Above the other programs',
  inOwnWindow: 'Plays in its own window',
  backToPage: 'Back into the page',
};
const chapters: Chapter[] = [
  { start: 0, end: 90, title: 'Welcome' },
  { start: 90, end: 300, title: 'The plan' },
  { start: 300, end: 600, title: 'Questions' },
];

let plays = 0;
let pauses = 0;
beforeEach(() => {
  plays = 0;
  pauses = 0;
  // jsdom has a dialog but shows nothing: show() and close() only flip `open`.
  HTMLDialogElement.prototype.show = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
  // jsdom plays nothing: a video that only keeps what it is told.
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value(this: HTMLMediaElement) {
      plays += 1;
      Object.defineProperty(this, 'paused', { configurable: true, value: false });
      return Promise.resolve();
    },
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value(this: HTMLMediaElement) {
      pauses += 1;
      Object.defineProperty(this, 'paused', { configurable: true, value: true });
    },
  });
});

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

async function show(props: Record<string, unknown> = {}) {
  const state = { open: true, src: 'blob:one', title: 'Weekly', start: 0, chapters, onclose: vi.fn(), labels, ...props };
  app = mount(VideoFloat, { target: document.body, props: state as never });
  flushSync();
  await tick();
  return state;
}

const dialog = () => document.querySelector<HTMLDialogElement>('[data-video-float]')!;
const video = () => document.querySelector<HTMLVideoElement>('[data-video]')!;

/** The recording knows its length (jsdom never loads one): 600 s, and the event a browser sends then. */
async function loaded(length = 600) {
  const v = video();
  Object.defineProperty(v, 'duration', { configurable: true, value: length });
  Object.defineProperty(v, 'readyState', { configurable: true, value: 1 });
  v.dispatchEvent(new Event('loadedmetadata'));
  flushSync();
  await tick();
}

/** A key pressed on `on`; what came of it: whether the browser's own handling was switched off, and whether the page saw it. */
function press(on: Element, key: string, init: KeyboardEventInit = {}) {
  let page = 0;
  const seen = () => {
    page += 1;
  };
  window.addEventListener('keydown', seen);
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  on.dispatchEvent(event);
  window.removeEventListener('keydown', seen);
  flushSync();
  return { prevented: event.defaultPrevented, page };
}

describe('the player over the page', () => {
  it('opens as a dialog that does not block the page, named by the recording, and plays from the second given', async () => {
    await show({ start: 312 });
    expect(dialog().open).toBe(true);
    expect(dialog().getAttribute('aria-labelledby')).toBe(dialog().querySelector('h2')!.id);
    expect(dialog().querySelector('h2')!.textContent).toBe('Weekly');
    expect(document.activeElement).toBe(dialog());
    // Before the recording knows its length nothing is led to.
    expect(video().currentTime).toBe(0);
    await loaded();
    expect(video().currentTime).toBe(312);
    expect(plays).toBe(1);
    expect(document.querySelector('[data-video-time]')!.textContent).toBe('05:12');
  });

  it('never begins after the end of the recording', async () => {
    await show({ start: 9000 });
    await loaded(600);
    expect(video().currentTime).toBe(600);
  });

  it('goes to the end of a recording that names no length as far as it can be sought, and stays where no end is known', async () => {
    // What a browser recorded itself: its length is Infinity, and a browser throws at a time that is not finite.
    await show({ start: 30 });
    await loaded(Number.POSITIVE_INFINITY);
    const times: number[] = [];
    Object.defineProperty(video(), 'currentTime', { configurable: true, get: () => times.at(-1) ?? 30, set: (at: number) => times.push(at) });
    let end = 0;
    Object.defineProperty(video(), 'seekable', { configurable: true, get: () => ({ length: end > 0 ? 1 : 0, start: () => 0, end: () => end }) });
    press(video(), 'End');
    expect(times).toEqual([]);
    end = 480;
    press(video(), 'End');
    expect(times).toEqual([480]);
  });

  it('leads with the arrows, Home and the chapter keys in a recording that names no length', async () => {
    await show({ start: 30 });
    await loaded(Number.POSITIVE_INFINITY);
    let at = 30;
    const set = (to: number) => {
      if (!Number.isFinite(to)) throw new TypeError('not finite'); // as a browser does
      at = to;
    };
    Object.defineProperty(video(), 'currentTime', { configurable: true, get: () => at, set });
    let end = 0;
    Object.defineProperty(video(), 'seekable', { configurable: true, get: () => ({ length: end > 0 ? 1 : 0, start: () => 0, end: () => end }) });
    // No end is known: the step itself is, in both directions, and never before the start.
    press(video(), 'ArrowRight');
    expect(at).toBe(35);
    press(video(), 'ArrowRight', { shiftKey: true });
    expect(at).toBe(65);
    press(video(), 'ArrowLeft');
    expect(at).toBe(60);
    press(video(), 'PageDown');
    expect(at).toBe(90);
    press(video(), 'Home');
    expect(at).toBe(0);
    press(video(), 'ArrowLeft');
    expect(at).toBe(0);
    // As far as it can be sought, and no further.
    end = 20;
    press(video(), 'ArrowRight', { shiftKey: true });
    expect(at).toBe(20);
  });

  it('stays open when Escape only drops a word that is being composed', async () => {
    const state = await show();
    await loaded();
    press(dialog(), 'Escape', { isComposing: true });
    expect(dialog().open).toBe(true);
    expect(state.onclose).not.toHaveBeenCalled();
  });

  it('takes a key once: the browser does not handle it again, and the page does not see it', async () => {
    await show();
    await loaded();
    video().currentTime = 100;
    expect(press(video(), 'ArrowRight')).toEqual({ prevented: true, page: 0 });
    expect(video().currentTime).toBe(105);
    expect(press(video(), 'ArrowLeft', { shiftKey: true })).toEqual({ prevented: true, page: 0 });
    expect(video().currentTime).toBe(75);
    press(video(), 'End');
    expect(video().currentTime).toBe(600);
    press(video(), 'Home');
    expect(video().currentTime).toBe(0);
    press(video(), 'ArrowLeft');
    expect(video().currentTime).toBe(0);
  });

  it('keeps a letter typed in it from the shortcuts of the page, and lets a chord through', async () => {
    await show();
    await loaded();
    expect(press(video(), 'n')).toEqual({ prevented: false, page: 0 });
    expect(press(video(), 's', { ctrlKey: true })).toEqual({ prevented: false, page: 1 });
  });

  it('plays and pauses with Space on the video, and leaves a button its Space', async () => {
    await show({ oninsertstamp: vi.fn() });
    await loaded();
    const before = plays;
    press(video(), ' ');
    expect(pauses).toBe(1);
    press(video(), ' ');
    expect(plays).toBe(before + 1);
    const button = document.querySelector('[data-video-stamp]')!;
    expect(press(button, ' ')).toEqual({ prevented: false, page: 0 });
    expect(pauses).toBe(1);
  });

  it('lists the chapters, marks the running one and says it, and a chapter leads to its start', async () => {
    await show();
    await loaded();
    const items = [...document.querySelectorAll<HTMLButtonElement>('[data-video-chapters] button')];
    expect(items.map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['00:00 Welcome', '01:30 The plan', '05:00 Questions']);
    expect(document.querySelector('[data-video-chapters]')!.getAttribute('aria-label')).toBe('Chapters');
    expect(items.map((b) => b.getAttribute('aria-current'))).toEqual(['true', null, null]);
    items[1]!.click();
    flushSync();
    expect(video().currentTime).toBe(90);
    expect(items.map((b) => b.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    expect(document.querySelector('[data-video-now]')!.textContent?.trim()).toBe('Chapter: The plan');
    // as the recording runs on
    video().currentTime = 301;
    video().dispatchEvent(new Event('timeupdate'));
    flushSync();
    expect(items.map((b) => b.getAttribute('aria-current'))).toEqual([null, null, 'true']);
  });

  it('draws chapters an app hands in with the same start (a list it did not read itself)', async () => {
    const same = [
      { start: 10, end: 10, title: 'A' },
      { start: 10, end: 10, title: 'B' },
      { start: 10, end: 20, title: 'C' },
    ];
    await show({ chapters: same });
    await loaded();
    expect([...document.querySelectorAll('[data-video-chapters] .name')].map((n) => n.textContent)).toEqual(['A', 'B', 'C']);
  });

  it('names the running second without a name on an element that cannot carry one', async () => {
    await show({ start: 312 });
    await loaded();
    const time = document.querySelector('[data-video-time]')!;
    expect(time.textContent).toBe('05:12');
    expect(time.parentElement?.textContent).toBe('Position 05:12');
    for (const span of document.querySelectorAll('[data-video-float] span')) expect(span.hasAttribute('aria-label')).toBe(false);
  });

  it('leads to a place again when it is asked a second time, though the second is the same', async () => {
    await show({ start: 312 });
    await loaded();
    expect(video().currentTime).toBe(312);
    // the person listened on
    video().currentTime = 400;
    video().pause();
    const before = plays;
    (app as unknown as { leadTo: (seconds: number) => void }).leadTo(312);
    flushSync();
    expect(video().currentTime).toBe(312);
    expect(plays).toBe(before + 1);
    expect(document.querySelector('[data-video-time]')!.textContent).toBe('05:12');
  });

  it('goes to the chapter before and after with Page Up and Page Down', async () => {
    await show();
    await loaded();
    video().currentTime = 200;
    press(video(), 'PageDown');
    expect(video().currentTime).toBe(300);
    press(video(), 'PageDown');
    expect(video().currentTime).toBe(300);
    video().currentTime = 400;
    press(video(), 'PageUp');
    expect(video().currentTime).toBe(300);
    press(video(), 'PageUp');
    expect(video().currentTime).toBe(90);
  });

  it('hands the running second to the app for a link and for a chapter, and offers neither without the app', async () => {
    const oninsertstamp = vi.fn();
    const onchapterhere = vi.fn();
    await show({ oninsertstamp, onchapterhere });
    await loaded();
    video().currentTime = 312.8;
    document.querySelector<HTMLButtonElement>('[data-video-stamp]')!.click();
    document.querySelector<HTMLButtonElement>('[data-video-chapter-here]')!.click();
    expect(oninsertstamp).toHaveBeenCalledWith(312);
    expect(onchapterhere).toHaveBeenCalledWith(312);
    await unmount(app!);
    app = undefined;
    await show();
    expect(document.querySelector('[data-video-stamp]')).toBeNull();
    expect(document.querySelector('[data-video-chapter-here]')).toBeNull();
  });

  it('shows what the app puts below the chapters, and a key typed in a field there is text, not a key of the player', async () => {
    const children = createRawSnippet(() => ({ render: () => '<form data-own><input aria-label="Title"></form>' }));
    await show({ children });
    await loaded();
    const field = document.querySelector<HTMLInputElement>('[data-video-float] [data-own] input')!;
    expect(field).not.toBeNull();
    // after the list of the chapters, so the window reads: the recording, its chapters, what the app asks
    expect(document.querySelector('[data-video-chapters]')!.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    video().currentTime = 100;
    for (const key of [' ', 'ArrowRight', 'Home', 'End', 'PageDown']) {
      expect(press(field, key).prevented, key).toBe(false);
    }
    expect(video().currentTime).toBe(100);
    // nothing of the app while there is no recording to play
    await unmount(app!);
    app = undefined;
    await show({ children, src: null });
    expect(document.querySelector('[data-own]')).toBeNull();
  });

  it('says that there are no chapters only where one can be added', async () => {
    await show({ chapters: [] });
    expect(document.querySelector('[data-video-chapters]')).toBeNull();
    expect(document.querySelector('[data-video-no-chapters]')).toBeNull();
    await unmount(app!);
    app = undefined;
    await show({ chapters: [], onchapterhere: vi.fn() });
    expect(document.querySelector('[data-video-no-chapters]')!.textContent).toBe('No chapters yet');
  });

  it('closes with Escape from anywhere in it and with the x, pauses, and gives the focus back', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const state = await show();
    await loaded();
    expect(press(video(), 'Escape')).toEqual({ prevented: true, page: 0 });
    expect(dialog().open).toBe(false);
    expect(state.onclose).toHaveBeenCalledTimes(1);
    expect(pauses).toBe(1);
    expect(document.activeElement).toBe(opener);
  });

  it('closes with the x', async () => {
    const state = await show();
    dialog().querySelector<HTMLButtonElement>('.close')!.click();
    expect(dialog().open).toBe(false);
    expect(state.onclose).toHaveBeenCalledTimes(1);
  });

  it('shows how far the read has come while there is nothing to play, and no video', async () => {
    await show({ src: null, progress: 0.42 });
    expect(video()).toBeNull();
    const loading = document.querySelector('[data-video-loading]')!;
    expect(loading.getAttribute('role')).toBe('status');
    expect(loading.textContent?.trim()).toBe('Reading the recording: 42 %');
    expect(loading.querySelector('progress')!.value).toBeCloseTo(0.42);
    await unmount(app!);
    app = undefined;
    await show({ src: null });
    expect(document.querySelector('[data-video-loading]')!.textContent?.trim()).toBe('Reading the recording');
  });

  it('says why a recording cannot be played, in the words of the app', async () => {
    await show({ src: null, problem: 'Too large to play in the page' });
    const problem = document.querySelector('[data-video-problem]')!;
    expect(problem.getAttribute('role')).toBe('alert');
    expect(problem.textContent).toBe('Too large to play in the page');
    expect(document.querySelector('[data-video-loading]')).toBeNull();
  });

  it('adds no landmark to the page: its head is no header (a header outside a section is a second banner)', async () => {
    await show({});
    expect(dialog().querySelector('[data-float-handle]')).not.toBeNull();
    expect(dialog().querySelector('header, footer, main, nav, aside')).toBeNull();
  });

  it('draws nothing of the recording while it is shut', async () => {
    await show({ open: false });
    expect(dialog().open).toBe(false);
    expect(dialog().children).toHaveLength(0);
  });
});

describe('the player in a window of its own', () => {
  // The window is the one of a frame: another document with its own `document` and events, as the browser's would be.
  let frame: HTMLIFrameElement;
  let refuse = false;
  let shut = 0;
  beforeEach(() => {
    refuse = false;
    shut = 0;
    document.documentElement.setAttribute('data-theme', 'dark');
    Object.assign(window, {
      documentPictureInPicture: {
        requestWindow: async () => {
          if (refuse) throw new DOMException('no press', 'NotAllowedError');
          frame = document.createElement('iframe');
          document.body.append(frame);
          const own = frame.contentWindow!;
          own.close = () => {
            shut += 1;
          };
          return own;
        },
      },
    });
  });
  afterEach(() => {
    document.documentElement.removeAttribute('data-theme');
    Reflect.deleteProperty(window, 'documentPictureInPicture');
  });
  const button = () => document.querySelector<HTMLButtonElement>('[data-video-own-window]');
  const own = () => frame.contentDocument!;
  const ownVideo = () => own().querySelector<HTMLVideoElement>('[data-video]')!;
  const settle = async () => {
    for (let i = 0; i < 4; i += 1) await tick();
  };
  const move = async () => {
    button()!.click();
    await settle();
  };
  const loadIn = async (v: HTMLVideoElement) => {
    Object.defineProperty(v, 'duration', { configurable: true, value: 600 });
    Object.defineProperty(v, 'readyState', { configurable: true, value: 1 });
    v.dispatchEvent(new Event('loadedmetadata'));
    flushSync();
    await tick();
  };

  it('is offered only where the browser has such a window and the app has the word for it', async () => {
    await show();
    expect(button()!.textContent).toBe('Own window');
    await unmount(app!);
    await show({ labels: { ...labels, ownWindow: undefined } });
    expect(button()).toBeNull();
    await unmount(app!);
    Reflect.deleteProperty(window, 'documentPictureInPicture');
    await show();
    expect(button()).toBeNull();
  });

  it('goes on there at the second it was at, with chapters, buttons and the look of the page', async () => {
    const oninsertstamp = vi.fn();
    await show({ start: 10, oninsertstamp });
    await loaded();
    video().currentTime = 95;
    await move();
    expect(video()).toBeNull();
    expect(document.querySelector('[data-video-away]')!.textContent).toBe('Plays in its own window');
    expect(own().title).toBe('Weekly');
    expect(own().documentElement.getAttribute('data-theme')).toBe('dark');
    // No button for a window of its own in that window.
    expect(own().querySelector('[data-video-own-window]')).toBeNull();
    await loadIn(ownVideo());
    expect(ownVideo().currentTime).toBe(95);
    expect(ownVideo().paused).toBe(false);
    // What is pressed there is heard, though it is another document.
    own().querySelector<HTMLButtonElement>('[data-video-stamp]')!.click();
    expect(oninsertstamp).toHaveBeenCalledWith(95);
    own().querySelectorAll<HTMLButtonElement>('[data-video-chapters] button')[2]!.click();
    expect(ownVideo().currentTime).toBe(300);
    ownVideo().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    expect(ownVideo().currentTime).toBe(305);
    // The theme of the page changes: the window follows.
    document.documentElement.setAttribute('data-theme', 'light');
    await new Promise((r) => setTimeout(r));
    expect(own().documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('comes back at its second, paused when it was: with the button, with Escape there, and when that window is closed', async () => {
    await show();
    await loaded();
    const ways: [string, () => void][] = [
      ['button', () => document.querySelector<HTMLButtonElement>('[data-video-back]')!.click()],
      ['Escape', () => ownVideo().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))],
      ['closed', () => frame.contentWindow!.dispatchEvent(new Event('pagehide'))],
    ];
    let at = 100;
    for (const [name, back] of ways) {
      await move();
      await loadIn(ownVideo());
      at += 50;
      ownVideo().currentTime = at;
      ownVideo().pause();
      const before = plays;
      back();
      await settle();
      expect(document.querySelector('[data-video-away]'), name).toBeNull();
      expect(own().querySelector('[data-video]'), name).toBeNull();
      expect(document.activeElement, name).toBe(dialog());
      await loaded();
      expect(video().currentTime, name).toBe(at);
      expect(plays, name).toBe(before);
      // Once: jsdom itself closes the window of a frame that is taken away, so it is counted before.
      expect(shut, name).toBe(1);
      frame.remove();
      shut = 0;
    }
  });

  it('closes with the player, also with Escape in the page', async () => {
    const state = await show();
    await loaded();
    await move();
    expect(press(dialog(), 'Escape').prevented).toBe(true);
    await settle();
    expect(shut).toBe(1);
    expect(own().querySelector('[data-video]')).toBeNull();
    expect(state.onclose).toHaveBeenCalledTimes(1);
  });

  it('stays in the page when the browser refuses the window', async () => {
    await show();
    await loaded();
    refuse = true;
    video().currentTime = 42;
    await move();
    expect(video().currentTime).toBe(42);
    expect(document.querySelector('[data-video-away]')).toBeNull();
  });
});
