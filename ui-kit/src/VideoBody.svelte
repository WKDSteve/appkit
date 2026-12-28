<script lang="ts">
  // The inside of the player (`VideoFloat.svelte`): the recording, the running time, the chapters and what the app puts
  // below them. It is drawn in the window over the page, or in a window of its own of the browser; the player decides
  // where, and hands the place it was at over with `resume`.
  import { onDestroy, type Snippet } from 'svelte';
  import { chapterAfter, chapterAt, chapterBefore, playerAction, stampText, type Chapter, type VideoFloatLabels } from './video-time';

  let {
    src,
    title,
    start,
    sound,
    chapters,
    resume = null,
    oninsertstamp,
    onchapterhere,
    onownwindow,
    children,
    labels,
  }: {
    src: string;
    title: string;
    start: number;
    sound: boolean;
    chapters: readonly Chapter[];
    /** Where the recording was before it moved here, and whether it played; it counts more than `start` once. */
    resume?: { at: number; playing: boolean } | null;
    oninsertstamp?: (seconds: number) => void;
    onchapterhere?: (seconds: number) => void;
    /** With it the bar offers a window of its own. */
    onownwindow?: () => void;
    children?: Snippet;
    labels: VideoFloatLabels;
  } = $props();

  let media: HTMLVideoElement | undefined = $state();
  let now = $state(0);
  /** The start that was last led to, with the address it was for: the same pair does not seek a second time. */
  let led: { src: string; start: number } | null = null;
  /** `resume`, until it was led to. */
  // svelte-ignore state_referenced_locally
  let from = resume;

  const running = $derived(chapterAt(chapters, now));
  const second = (): number => Math.floor(media?.currentTime ?? now);

  /**
   * The end of the recording, as far as the browser knows it: a recording a browser wrote itself often names no length
   * (`Infinity`), and then the end is as far as it can be sought. Infinity when neither is known.
   */
  function lengthOf(of: HTMLVideoElement): number {
    if (Number.isFinite(of.duration)) return of.duration;
    const reach = of.seekable.length > 0 ? of.seekable.end(of.seekable.length - 1) : 0;
    return Number.isFinite(reach) && reach > 0 ? reach : Number.POSITIVE_INFINITY;
  }

  /** Leads to `to`, inside the recording (its length is not known before its first data). */
  function lead(to: number): void {
    if (!media) return;
    const at = Math.min(Math.max(0, to), lengthOf(media));
    // "To the end" of a recording whose end nobody knows: a browser throws at a time that is not finite.
    if (!Number.isFinite(at)) return;
    media.currentTime = at;
    now = media.currentTime;
  }

  /** See `leadTo` of the player. */
  export function leadTo(seconds: number): void {
    if (!media) return;
    led = { src, start: seconds };
    from = null;
    lead(seconds);
    void media.play()?.catch(() => undefined);
  }

  /** Where the recording is and whether it plays, for the place it goes on at. */
  export function place(): { at: number; playing: boolean } {
    // Not led to its place yet (its length is not known): that place is still the one that counts.
    if (from) return from;
    return { at: media?.currentTime ?? now, playing: media ? !media.paused : false };
  }

  // The start: once the recording knows its length, and again when the app names another second.
  $effect(() => {
    const at = start;
    const address = src;
    if (!media) return;
    if (led && led.src === address && led.start === at) return;
    const go = (): void => {
      led = { src: address, start: at };
      const back = from;
      from = null;
      lead(back ? back.at : at);
      if (!back || back.playing) void media?.play()?.catch(() => undefined);
    };
    if (media.readyState >= 1) go();
    else media.addEventListener('loadedmetadata', go, { once: true });
    return () => media?.removeEventListener('loadedmetadata', go);
  });

  // A video that is taken out of the page may still sound for a moment.
  let element: HTMLVideoElement | undefined;
  $effect(() => {
    if (media) element = media;
  });
  export function pause(): void {
    if (element && !element.paused) element.pause();
  }
  onDestroy(pause);

  function toggle(): void {
    if (!media) return;
    if (media.paused) void media.play()?.catch(() => undefined);
    else media.pause();
  }

  /**
   * A key of the player (see `playerAction`), as the window it stands in hears it on the way down to the element that
   * has the focus: Chrome's own controls listen on the video itself and seek with the arrows whatever a later listener
   * says, so the key must not get there. `close` is what Escape does in that window.
   */
  export function key(event: KeyboardEvent, close: () => void): void {
    // A key that belongs to a word being composed (Japanese, Chinese): Escape drops the word, not the player.
    if (event.isComposing) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const action = playerAction(event, { tag: target?.tagName ?? '', editable: target?.isContentEditable === true });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    switch (action.do) {
      case 'close':
        close();
        break;
      case 'toggle':
        toggle();
        break;
      case 'seek':
        lead((media?.currentTime ?? 0) + action.by);
        break;
      case 'to':
        lead(action.where === 'start' ? 0 : Number.POSITIVE_INFINITY);
        break;
      case 'chapter': {
        const at = media?.currentTime ?? 0;
        const to = action.dir < 0 ? chapterBefore(chapters, at) : chapterAfter(chapters, at);
        if (to !== null) lead(to);
        break;
      }
    }
  }
</script>

<!-- svelte-ignore a11y_media_has_caption: a recording of a meeting has none; chapters are listed below -->
<video
  bind:this={media}
  {src}
  controls
  playsinline
  preload="metadata"
  aria-label={title}
  class:sound
  data-video
  ontimeupdate={() => (now = media?.currentTime ?? 0)}
  onseeked={() => (now = media?.currentTime ?? 0)}
></video>
<div class="bar">
  <!-- The word for a screen reader stands beside the time: a span cannot carry a name of its own. -->
  <span class="time"><span class="sr-only">{`${labels.position} `}</span><span data-video-time>{stampText(now)}</span></span>
  {#if oninsertstamp}
    <button type="button" data-video-stamp data-hint={labels.insertStampHint} onclick={() => oninsertstamp(second())}>{labels.insertStamp}</button>
  {/if}
  {#if onchapterhere}
    <button type="button" data-video-chapter-here data-hint={labels.chapterHereHint} onclick={() => onchapterhere(second())}>{labels.chapterHere}</button>
  {/if}
  {#if onownwindow && labels.ownWindow}
    <button type="button" data-video-own-window data-hint={labels.ownWindowHint} onclick={onownwindow}>{labels.ownWindow}</button>
  {/if}
</div>
{#if chapters.length > 0}
  <ol class="chapters" aria-label={labels.chapters} data-video-chapters>
    {#each chapters as chapter, i (i)}
      <li>
        <button type="button" class:running={i === running} aria-current={i === running ? 'true' : undefined} onclick={() => lead(chapter.start)}>
          <span class="at">{stampText(chapter.start)}</span>
          <span class="name">{chapter.title}</span>
        </button>
      </li>
    {/each}
  </ol>
{:else if onchapterhere}
  <p class="none" data-video-no-chapters>{labels.noChapters}</p>
{/if}
<p class="sr-only" aria-live="polite" data-video-now>
  {running >= 0 ? labels.nowChapter.replace('{title}', chapters[running]?.title ?? '') : ''}
</p>
{@render children?.()}

<style>
  button {
    font: inherit;
    color: inherit;
    background: none;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 0.15rem 0.6rem;
    min-block-size: 24px;
    cursor: pointer;
  }
  video {
    display: block;
    width: 100%;
    min-height: 0;
    flex: 1 1 auto;
    background: var(--bg);
    border-radius: var(--radius);
  }
  video.sound {
    flex: 0 0 auto;
    height: 3.5rem;
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem 0.6rem;
  }
  .time {
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    margin-inline-end: auto;
  }
  .chapters {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 9rem;
    overflow: auto;
    flex: 0 0 auto;
  }
  .chapters button {
    display: flex;
    gap: 0.6rem;
    width: 100%;
    text-align: start;
    border: 0;
    border-inline-start: 3px solid transparent;
    border-radius: 0;
    padding: 0.2rem 0.5rem;
  }
  /* The running chapter: a bar, a heavier weight and a sign before its time, never the colour alone. */
  .chapters button.running {
    border-inline-start-color: var(--accent);
    background: var(--accent-soft);
    font-weight: 600;
  }
  /* The sign has its room in every row, so the times stand in one column. */
  .at::before {
    content: '› ';
    visibility: hidden;
  }
  .chapters button.running .at::before {
    visibility: visible;
  }
  .at {
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  .running .at {
    color: inherit;
  }
  .none {
    margin: 0;
    color: var(--muted);
  }
  @media (pointer: coarse) {
    button {
      min-block-size: 44px;
    }
    .chapters button {
      align-items: center;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .chapters button {
      transition: background-color 120ms;
    }
  }
</style>
