// A place in a recording, as people write it and as a link carries it, and the chapters of a recording.
//
// In a document a place is a Markdown link with a media fragment: `[05:12](assets/videos/meeting.webm#t=312)`. The
// text is for the reader, the fragment (W3C Media Fragments, `#t=`) is what counts; a program that knows nothing of
// this still opens the recording. Chapters lie in a WebVTT file beside the recording (`<name>.chapters.vtt`): this
// reads one for a page that holds the file itself; an app whose engine reads the chapters hands them over as they are.
// Nothing here touches the page or a file.

/** A chapter of a recording, in seconds from its start. `end` is where the next one begins, or the recording ends. */
export interface Chapter {
  start: number;
  end: number;
  title: string;
}

/** The file endings a recording has: what a link must end in to count as a place in one. */
export const RECORDING_ENDINGS = ['webm', 'mp4', 'm4v', 'mov', 'ogv', 'mkv', 'mp3', 'm4a', 'ogg', 'oga', 'opus', 'wav', 'flac'];

const two = (n: number): string => String(n).padStart(2, '0');

/**
 * Seconds as people read them: `05:12`, from one hour on `1:02:03`. Whole seconds, never negative; something that is
 * no number reads as the start.
 */
export function stampText(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${two(m)}:${two(s % 60)}`;
}

/**
 * What somebody typed as a place, in seconds: `5:12`, `05:12`, `1:02:03`, with fractions of a second (`5:12.5`). The
 * minutes and seconds of a longer form stay below 60. Anything else is no place (null): a bare number is not taken,
 * it could be anything.
 */
export function stampSeconds(text: string): number | null {
  const m = /^(?:(\d{1,3}):)?(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  const hours = m[1] === undefined ? 0 : Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  if (seconds > 59 || (m[1] !== undefined && minutes > 59)) return null;
  const fraction = m[4] === undefined ? 0 : Number(`0.${m[4]}`);
  return hours * 3600 + minutes * 60 + seconds + fraction;
}

/** One side of a media fragment (`312`, `312.5`, `5:12`, `1:02:03`, with `npt:` before it) in seconds. */
function nptSeconds(text: string): number | null {
  const t = text.startsWith('npt:') ? text.slice(4) : text;
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
  return stampSeconds(t);
}

/** What a link names: the recording without its fragment, and the second it starts at (0 without one). */
export interface RecordingPlace {
  file: string;
  start: number;
}

/**
 * A link read as a place in a recording: its path ends like a recording, and a fragment `#t=` (alone or among others,
 * `#t=312`, `#t=312,340`, `#t=npt:5:12`) gives the second. A link to something else, or with a time that cannot be
 * read, is none (null): it stays the link it was.
 */
export function recordingPlace(href: string): RecordingPlace | null {
  const hash = href.indexOf('#');
  const file = hash < 0 ? href : href.slice(0, hash);
  const query = file.indexOf('?');
  const path = query < 0 ? file : file.slice(0, query);
  const dot = path.lastIndexOf('.');
  if (dot < 0 || !RECORDING_ENDINGS.includes(path.slice(dot + 1).toLowerCase())) return null;
  if (hash < 0) return { file, start: 0 };
  let start = 0;
  for (const part of href.slice(hash + 1).split('&')) {
    if (!part.startsWith('t=')) continue;
    const from = part.slice(2).split(',')[0] ?? '';
    let seconds: number | null = 0;
    if (from !== '') {
      // A link somebody typed need not be encoded as an address is: that is no place, and nothing to throw over.
      try {
        seconds = nptSeconds(decodeURIComponent(from));
      } catch {
        return null;
      }
    }
    if (seconds === null) return null;
    start = seconds;
  }
  return { file, start };
}

// A name with one of these is no path the reader of the kit takes (`markdown-links.ts` refuses the same in a decoded
// path): a link to it could be written but not opened again.
const UNWRITABLE = /[\\:?#%\u0000-\u001f\u007f]/;
// What would end the address of a Markdown link or be read as something else in it: white space and the brackets.
// Everything else stays as it is typed, so that a person reads the name in the text (an umlaut is no `%C3%9C`).
const BREAKS = /[\s()<>]/g;

/**
 * The Markdown of a place: `[05:12](<file>#t=312)`. Whole seconds. `file` is the path as it is (the decoded one a
 * reader hands out). Null for a name the reader would not take back (`#`, `%`, `?`, `:`, a backslash, a control
 * character): the app then offers no place for that recording and says why.
 */
export function stampLink(file: string, seconds: number): string | null {
  if (UNWRITABLE.test(file)) return null;
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  // encodeURIComponent writes the bytes of a sign (a blank outside ASCII has several); it leaves the round brackets.
  const path = file.replace(BREAKS, (c) => (c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c)));
  return `[${stampText(s)}](${path}#t=${s})`;
}

/** The chapters of a WebVTT file, and what of it could not be taken (each with the line it stands on, from 1). */
export interface ChaptersRead {
  chapters: Chapter[];
  problems: { line: number; what: 'no_header' | 'bad_time' | 'no_title' | 'overlap' | 'same_start' }[];
}

/** A WebVTT time (`mm:ss.ttt` or `hh:mm:ss.ttt`) in seconds. */
function vttSeconds(text: string): number | null {
  const m = /^(?:(\d{2,}):)?(\d{2}):(\d{2})\.(\d{3})$/.exec(text);
  if (!m) return null;
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  if (minutes > 59 || seconds > 59) return null;
  return (m[1] === undefined ? 0 : Number(m[1])) * 3600 + minutes * 60 + seconds + Number(m[4]) / 1000;
}

/**
 * The chapters of a `.chapters.vtt`: each cue is one, its first line of text the title. Notes, styles and regions are
 * passed over. A cue whose times cannot be read, that has no text, or that begins before the one before it ends is
 * left out and named; the rest stands. Sorted by their start.
 */
export function readChapters(vtt: string): ChaptersRead {
  const lines = vtt.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const problems: ChaptersRead['problems'] = [];
  const found: (Chapter & { line: number })[] = [];
  if (!/^WEBVTT(?:[ \t]|$)/.test(lines[0] ?? '')) problems.push({ line: 1, what: 'no_header' });
  let i = 1;
  while (i < lines.length) {
    // a block: the lines up to the next empty one
    while (i < lines.length && lines[i] === '') i += 1;
    const first = i;
    while (i < lines.length && lines[i] !== '') i += 1;
    const block = lines.slice(first, i);
    if (block.length === 0) continue;
    if (/^(?:NOTE|STYLE|REGION)(?:[ \t]|$)/.test(block[0] ?? '')) continue;
    const at = block.findIndex((line) => line.includes('-->'));
    if (at < 0) continue;
    const [from, rest] = (block[at] ?? '').split('-->');
    const start = vttSeconds((from ?? '').trim());
    const end = vttSeconds((rest ?? '').trim().split(/[ \t]/)[0] ?? '');
    if (start === null || end === null || end < start) {
      problems.push({ line: first + at + 1, what: 'bad_time' });
      continue;
    }
    const title = (block[at + 1] ?? '').trim();
    if (title === '') {
      problems.push({ line: first + at + 1, what: 'no_title' });
      continue;
    }
    found.push({ start, end, title, line: first + at + 1 });
  }
  found.sort((a, b) => a.start - b.start);
  const chapters: Chapter[] = [];
  for (const { line, ...chapter } of found) {
    const before = chapters.at(-1);
    // One chapter per start: chapters without a length would otherwise pass the check below side by side.
    if (before && chapter.start === before.start) {
      problems.push({ line, what: 'same_start' });
      continue;
    }
    if (before && chapter.start < before.end) {
      problems.push({ line, what: 'overlap' });
      continue;
    }
    chapters.push(chapter);
  }
  return { chapters, problems };
}

/** The index of the chapter that runs at `seconds` (the last one that has begun and not ended), or -1. */
export function chapterAt(chapters: readonly Chapter[], seconds: number): number {
  for (let i = chapters.length - 1; i >= 0; i -= 1) {
    const chapter = chapters[i];
    if (chapter && seconds >= chapter.start) return seconds < chapter.end ? i : -1;
  }
  return -1;
}

/**
 * Where "the chapter before" leads from `seconds`: the start of the running chapter when it has run for more than
 * `grace` seconds, else the start of the one before it; before the first chapter, the start of the recording.
 */
export function chapterBefore(chapters: readonly Chapter[], seconds: number, grace = 3): number {
  let target = 0;
  for (const chapter of chapters) {
    if (chapter.start + grace < seconds) target = chapter.start;
    else break;
  }
  return target;
}

/** Where "the next chapter" leads from `seconds`: the start of the first chapter after it, or null when there is none. */
export function chapterAfter(chapters: readonly Chapter[], seconds: number): number | null {
  for (const chapter of chapters) if (chapter.start > seconds) return chapter.start;
  return null;
}

/** The words of `VideoFloat`. */
export interface VideoFloatLabels {
  close: string;
  chapters: string;
  noChapters: string;
  insertStamp: string;
  insertStampHint: string;
  chapterHere: string;
  chapterHereHint: string;
  loading: string;
  loadingPercent: string;
  position: string;
  nowChapter: string;
  /** The button for a window of its own; without this word it is not offered. */
  ownWindow?: string;
  ownWindowHint?: string;
  /** Stands in the page while the player is in its own window. */
  inOwnWindow?: string;
  backToPage?: string;
}

/** The labels of `VideoFloat` from a dictionary that holds the `kit.video.*` keys of `kitTexts`. */
export function videoFloatLabels(t: (key: string) => string): VideoFloatLabels {
  return {
    close: t('kit.video.close'),
    chapters: t('kit.video.chapters'),
    noChapters: t('kit.video.noChapters'),
    insertStamp: t('kit.video.insertStamp'),
    insertStampHint: t('kit.video.insertStampHint'),
    chapterHere: t('kit.video.chapterHere'),
    chapterHereHint: t('kit.video.chapterHereHint'),
    loading: t('kit.video.loading'),
    loadingPercent: t('kit.video.loadingPercent'),
    position: t('kit.video.position'),
    nowChapter: t('kit.video.nowChapter'),
    ownWindow: t('kit.video.ownWindow'),
    ownWindowHint: t('kit.video.ownWindowHint'),
    inOwnWindow: t('kit.video.inOwnWindow'),
    backToPage: t('kit.video.backToPage'),
  };
}

/** What a key does in the player. */
export type PlayerAction =
  | { do: 'toggle' }
  | { do: 'seek'; by: number }
  | { do: 'to'; where: 'start' | 'end' }
  | { do: 'chapter'; dir: -1 | 1 }
  | { do: 'close' };

/** How far an arrow key leads, in seconds, and how far with Shift. */
export const SEEK_STEP = 5;
export const SEEK_LEAP = 30;

/** The elements whose own keys go before the player's: what is typed into them is text, a press of Space a choice. */
const TYPING = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * What a key pressed in the player does, or null when it is not the player's (it then does what it does anywhere).
 * `target` is the tag of the element that has the focus and whether it is edited: in a field only Escape is the
 * player's, and on a button Space and Enter press the button.
 */
export function playerAction(
  key: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  target: { tag: string; editable?: boolean },
): PlayerAction | null {
  if (key.ctrlKey || key.metaKey || key.altKey) return null;
  if (key.key === 'Escape') return { do: 'close' };
  const tag = target.tag.toUpperCase();
  if (TYPING.has(tag) || target.editable) return null;
  switch (key.key) {
    case ' ':
    case 'k':
    case 'K':
      return tag === 'BUTTON' || tag === 'A' ? null : { do: 'toggle' };
    case 'ArrowLeft':
      return { do: 'seek', by: key.shiftKey ? -SEEK_LEAP : -SEEK_STEP };
    case 'ArrowRight':
      return { do: 'seek', by: key.shiftKey ? SEEK_LEAP : SEEK_STEP };
    case 'Home':
      return { do: 'to', where: 'start' };
    case 'End':
      return { do: 'to', where: 'end' };
    case 'PageUp':
      return { do: 'chapter', dir: -1 };
    case 'PageDown':
      return { do: 'chapter', dir: 1 };
    default:
      return null;
  }
}
