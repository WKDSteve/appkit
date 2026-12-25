<script lang="ts">
  // A recording played over the page, from a second somebody pointed at: a small window that stays while the person
  // goes on working. It is a dialog that does not block the page (`show()`, not `showModal()`: the page stays usable,
  // and a browser without the Popover API shows it the same). Escape or the x closes it and gives the focus back to
  // where it came from.
  //
  // The app brings everything: the address to play (`src`, null while it is still read), the chapters, the words. The
  // window reads and writes no file; what the person asks for ("a link to this second", "a chapter here") goes to the
  // app as a call with the second. What the app shows for it (a form for the title of a chapter, why something was
  // not written) stands in the window, below the chapters (`children`): a key typed in a field there is text.
  //
  // Keys (see `playerAction`): Space plays and pauses, the arrows lead 5 s (with Shift 30 s), Home and End to the
  // start and the end, Page Up and Page Down to the chapter before and after. A key the window takes is taken once:
  // it never reaches the video, whose own controls would seek as well (Chrome by 1 % of the length, whatever
  // `preventDefault` says), and no key typed in the window reaches the shortcuts of the page.
  import type { Snippet } from 'svelte';
  import type { FloatAction, FloatingParams } from './floating';
  import { chapterAfter, chapterAt, chapterBefore, playerAction, stampText, type Chapter, type VideoFloatLabels } from './video-time';

  const stayPut: FloatAction = () => ({ update() {}, destroy() {} });

  let {
    open,
    src,
    title,
    start = 0,
    sound = false,
    chapters = [],
    progress = null,
    problem = null,
    onclose,
    oninsertstamp,
    onchapterhere,
    children,
    labels,
    float = stayPut,
    floatParams = { kind: 'videofloat', moveLabel: '', moveHint: '' },
  }: {
    open: boolean;
    /** The address to play; null while the app still reads the recording (or could not). */
    src: string | null;
    /** The name of the recording: the title of the window. */
    title: string;
    /** The second to begin at. A new value while the window is open leads there. */
    start?: number;
    /** A recording without a picture: the window shows no black field for it. */
    sound?: boolean;
    chapters?: readonly Chapter[];
    /** How far the read has come, 0 to 1; null when that is not known. */
    progress?: number | null;
    /** Why the recording cannot be played, in the app's words. */
    problem?: string | null;
    onclose: () => void;
    /** With it the window offers a link to the running second. */
    oninsertstamp?: (seconds: number) => void;
    /** With it the window offers a chapter from the running second. */
    onchapterhere?: (seconds: number) => void;
    /** What the app shows in the window below the chapters, while a recording is there to play. */
    children?: Snippet;
    /** The words (`videoFloatLabels` makes them from `kitTexts`). */
    labels: VideoFloatLabels;
    /** Makes the window movable and sizable: the action of the app (`floatingIn`), with its words. */
    float?: FloatAction;
    floatParams?: FloatingParams;
  } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let media: HTMLVideoElement | undefined = $state();
  let now = $state(0);
  /** What had the focus in the page when the window opened, or took it there since: it gets it back. */
  let opener: HTMLElement | null = null;
  /** The start that was last led to, with the address it was for: the same pair does not seek a second time. */
  let led: { src: string; start: number } | null = null;

  const uid = $props.id();
  const running = $derived(chapterAt(chapters, now));
  const second = (): number => Math.floor(media?.currentTime ?? now);

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.show();
      dialog.focus();
    }
    if (!open && dialog.open) close();
  });

  // The page stays usable while the window is open: the focus goes back to where the person last was in the page (the
  // place pressed last), not to where the window was first opened from.
  $effect(() => {
    if (!open) return;
    const outside = (event: FocusEvent): void => {
      if (event.target instanceof HTMLElement && !dialog?.contains(event.target)) opener = event.target;
    };
    document.addEventListener('focusin', outside);
    return () => document.removeEventListener('focusin', outside);
  });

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

  /**
   * Leads to a second and plays from there, whatever was led to before: for a place that is asked a second time while
   * the player is open (the `start` it names is the same, so the effect below has nothing to do).
   */
  export function leadTo(seconds: number): void {
    if (!media || src === null) return;
    led = { src, start: seconds };
    lead(seconds);
    void media.play()?.catch(() => undefined);
  }

  // The start: once the recording knows its length, and again when the app names another second.
  $effect(() => {
    const at = start;
    const address = src;
    if (!media || address === null || !open) return;
    if (led && led.src === address && led.start === at) return;
    const go = (): void => {
      led = { src: address, start: at };
      lead(at);
      void media?.play()?.catch(() => undefined);
    };
    if (media.readyState >= 1) go();
    else media.addEventListener('loadedmetadata', go, { once: true });
    return () => media?.removeEventListener('loadedmetadata', go);
  });

  function toggle(): void {
    if (!media) return;
    if (media.paused) void media.play()?.catch(() => undefined);
    else media.pause();
  }

  /**
   * The keys of the player, taken on the way down to the element that has the focus: Chrome's own controls listen on
   * the video itself and seek with the arrows whatever a later listener says, so the key must not get there. The
   * handle that moves the window keeps its arrow keys.
   */
  function onkeydown(event: KeyboardEvent): void {
    // A key that belongs to a word being composed (Japanese, Chinese): Escape drops the word, not the player.
    if (event.isComposing) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('[data-float-move]') && event.key !== 'Escape') return;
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

  /** What is typed in the window is the window's: the shortcuts of the page do not see it. A chord (Ctrl+S) is not typed. */
  function typedHere(event: KeyboardEvent): void {
    if (!event.ctrlKey && !event.metaKey && !event.altKey) event.stopPropagation();
  }

  /**
   * The focus goes back into the page. The browser puts it where the window was opened from as it closes; this puts
   * it where the person was last, at once (the `close` event comes later, and a key typed in between must not land
   * somewhere else).
   */
  function giveBack(): void {
    const back = opener;
    opener = null;
    if (back?.isConnected) back.focus();
  }

  /**
   * Shuts the dialog. Chrome puts the focus on what opened the window while it closes; that is the browser's doing,
   * not the person's, so it does not count as where they were last.
   */
  function close(): void {
    const back = opener;
    dialog?.close();
    opener = back;
    giveBack();
  }

  function closed(): void {
    media?.pause();
    led = null;
    now = 0;
    onclose();
    giveBack();
  }
</script>

<dialog
  bind:this={dialog}
  use:float={floatParams}
  class="video-float"
  class:sound
  aria-labelledby="{uid}-title"
  tabindex="-1"
  data-video-float
  onkeydowncapture={onkeydown}
  onkeydown={typedHere}
  onkeyup={typedHere}
  onclose={closed}
>
  <!-- Nothing of the recording is in the page while the window is shut. -->
  {#if open}
    <!-- A div, not a header: a header that stands in no section is the banner of the page, and the page has one. -->
    <div class="head float-clear" data-float-handle>
      <h2 id="{uid}-title">{title}</h2>
      <button type="button" class="close" aria-label={labels.close} data-hint={labels.close} onclick={close}>×</button>
    </div>
    {#if problem}
      <p class="problem" role="alert" data-video-problem>{problem}</p>
    {:else if src === null}
      <p class="loading" role="status" data-video-loading>
        {#if progress === null}
          {labels.loading}
          <progress aria-label={labels.loading}></progress>
        {:else}
          {labels.loadingPercent.replace('{percent}', String(Math.round(progress * 100)))}
          <progress aria-label={labels.loading} max="1" value={progress}></progress>
        {/if}
      </p>
    {:else}
      <!-- svelte-ignore a11y_media_has_caption: a recording of a meeting has none; chapters are listed below -->
      <video
        bind:this={media}
        {src}
        controls
        playsinline
        preload="metadata"
        aria-label={title}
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
    {/if}
  {/if}
</dialog>

<style>
  .video-float {
    position: fixed;
    inset: auto 1rem 1rem auto;
    margin: 0;
    z-index: 40;
    box-sizing: border-box;
    width: min(28rem, calc(100vw - 2rem));
    max-height: calc(100vh - 2rem);
    padding: 0.5rem 0.75rem 0.75rem;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow);
    /* The grip in the corner comes with `use:floating` (`dialog.floating` of base.css), where the browser has one. */
    overflow: auto;
  }
  .video-float[open] {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .video-float:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }
  h2 {
    margin: 0;
    font-size: 1rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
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
  .close {
    border: 0;
    color: var(--muted);
    font-size: 1.4rem;
    line-height: 1;
    min-inline-size: 24px;
  }
  video {
    display: block;
    width: 100%;
    min-height: 0;
    flex: 1 1 auto;
    background: var(--bg);
    border-radius: var(--radius);
  }
  .sound video {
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
  .problem,
  .loading,
  .none {
    margin: 0;
    color: var(--muted);
  }
  .problem {
    color: var(--text);
    border-inline-start: 3px solid var(--bad);
    padding-inline-start: 0.5rem;
  }
  progress {
    display: block;
    width: 100%;
    margin-block-start: 0.3rem;
  }
  @media (pointer: coarse) {
    button {
      min-block-size: 44px;
    }
    .close {
      min-inline-size: 44px;
    }
    .chapters button {
      align-items: center;
    }
  }
  /* A narrow window has no room to float in: the player is a sheet at its lower edge, whatever place was kept. */
  @media (max-width: 640px) {
    .video-float {
      inset: auto 0 0 0 !important;
      width: 100% !important;
      max-width: 100% !important;
      height: auto !important;
      max-height: 70vh !important;
      border-radius: var(--radius-lg) var(--radius-lg) 0 0;
      border-inline: 0;
      border-block-end: 0;
    }
    /* A sheet has no corner to pull at. */
    @supports (resize: both) {
      .video-float {
        resize: none !important;
      }
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .chapters button {
      transition: background-color 120ms;
    }
  }
</style>
