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
  //
  // Where the browser has one (Document Picture-in-Picture), the player can move into a window of its own that stays
  // above the other programs, with its chapters and buttons, at the second it was at. The window over the page then
  // says so and brings it back; closing the other window does the same, and closing this one closes both.
  import { flushSync, mount, unmount, type Snippet } from 'svelte';
  import type { FloatAction, FloatingParams } from './floating';
  import { canOwnWindow, openOwnWindow } from './own-window';
  import VideoBody from './VideoBody.svelte';
  import { playerAction, type Chapter, type VideoFloatLabels } from './video-time';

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
  /** The inside of the player: in the page, or in the window of its own. */
  let inPage: VideoBody | undefined = $state();
  let own: { window: Window; body: VideoBody } | null = $state.raw(null);
  /** Where the recording goes on after it moved. */
  let resume: { at: number; playing: boolean } | null = $state.raw(null);
  /** What had the focus in the page when the window opened, or took it there since: it gets it back. */
  let opener: HTMLElement | null = null;
  const uid = $props.id();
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
   * Leads to a second and plays from there, whatever was led to before: for a place that is asked a second time while
   * the player is open (the `start` it names is the same, so the effect below has nothing to do).
   */
  export function leadTo(seconds: number): void {
    if (src !== null) (own?.body ?? inPage)?.leadTo(seconds);
  }

  /**
   * Move the recording into a window of its own. The browser opens one only for a press of the person, and may refuse;
   * then the player stays where it is.
   */
  async function toOwnWindow(): Promise<void> {
    if (own || src === null) return;
    const opened = await openOwnWindow({ width: 448, height: sound ? 320 : 480, title });
    if (!opened) return;
    // The player was shut, or its recording was given back, while the browser opened the window.
    if (!open || !inPage || src === null) {
      opened.close();
      return;
    }
    const at = inPage.place();
    const target = opened.document.body;
    target.classList.add('video-own-window');
    // What the app puts below the chapters finds its player the same way as in the page.
    target.setAttribute('data-video-float', '');
    // Drawn anew there rather than moved: a click is heard at the root a component was mounted in, so an element that
    // moves to another document loses its handlers.
    const body = mount(VideoBody, {
      target,
      props: {
        get src() {
          return src ?? '';
        },
        get title() {
          return title;
        },
        get start() {
          return start;
        },
        get sound() {
          return sound;
        },
        get chapters() {
          return chapters;
        },
        get oninsertstamp() {
          return oninsertstamp;
        },
        get onchapterhere() {
          return onchapterhere;
        },
        get children() {
          return children;
        },
        get labels() {
          return labels;
        },
        resume: at,
      },
    }) as VideoBody;
    own = { window: opened, body };
    opened.addEventListener('keydown', (event) => body.key(event, () => toPage()), { capture: true });
    // Closed by its own x: the player goes on in the page.
    opened.addEventListener('pagehide', () => {
      if (own?.window === opened) toPage();
    });
    flushSync();
  }

  /** The recording goes on in the page, at the second it is at. */
  function toPage(): void {
    if (!own) return;
    resume = own.body.place();
    leaveOwnWindow();
    flushSync();
    dialog?.focus();
  }

  function leaveOwnWindow(): void {
    const was = own;
    own = null;
    if (!was) return;
    void unmount(was.body);
    was.window.close();
  }

  // The recording is gone (another one is read, or it cannot be played), or the player leaves the page.
  $effect(() => {
    if (src === null || problem) leaveOwnWindow();
  });
  $effect(() => leaveOwnWindow);

  /**
   * The keys of the player, taken on the way down to the element that has the focus. The handle that moves the window
   * keeps its arrow keys, and Escape closes also while there is nothing to play in here.
   */
  function onkeydown(event: KeyboardEvent): void {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('[data-float-move]') && event.key !== 'Escape') return;
    if (inPage) {
      inPage.key(event, close);
      return;
    }
    if (event.isComposing) return;
    if (playerAction(event, { tag: target?.tagName ?? '', editable: target?.isContentEditable === true })?.do !== 'close') return;
    event.preventDefault();
    event.stopPropagation();
    close();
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
    inPage?.pause();
    leaveOwnWindow();
    resume = null;
    onclose();
    giveBack();
  }
</script>

<dialog
  bind:this={dialog}
  use:float={floatParams}
  class="video-float"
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
      {#if own}
        <p class="away" role="status" data-video-away>{labels.inOwnWindow}</p>
        <button type="button" class="back" data-video-back onclick={toPage}>{labels.backToPage}</button>
      {:else}
        <VideoBody
          bind:this={inPage}
          {src}
          {title}
          {start}
          {sound}
          {chapters}
          {resume}
          {oninsertstamp}
          {onchapterhere}
          onownwindow={canOwnWindow() ? () => void toOwnWindow() : undefined}
          {children}
          {labels}
        />
      {/if}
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
  .problem,
  .loading,
  .away {
    margin: 0;
    color: var(--muted);
  }
  .back {
    align-self: start;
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
</style>
