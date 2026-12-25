// The recording a player holds, as an address the page can play. A page that reads a recording with its session (a
// `<video src>` would not send it) gets it as a blob; this keeps the one address of that blob and gives it back to the
// browser as soon as the player closes or turns to another recording, and ends a read that is still under way then.
// Without that a closed player keeps the whole recording in the memory of the page.

/** How far a read has come: the bytes read, and the size of the recording when it is known. */
export type Progress = (done: number, total: number | null) => void;

/** Reads a recording. It ends early when `signal` says so (and may then reject). */
export type RecordingLoader = (signal: AbortSignal, progress: Progress) => Promise<Blob>;

/** What a read came to: the address to play, or why there is none. `gone`: the player turned away meanwhile. */
export type SourceAnswer = { url: string } | { failed: unknown } | 'too_large' | 'gone';

/** The two calls of `URL` this needs (a test hands in its own). */
export interface ObjectUrls {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

/**
 * The largest recording a page takes into its memory to play it, in bytes. A blob lies in the memory of the browser as
 * a whole; beyond this the app says so and names the file instead.
 */
export const MAX_PLAY_BYTES = 512 * 1024 * 1024;

export interface SourceHolder {
  /**
   * Turns to a recording: what was held is given back, a read under way is ended, then `load` runs. The answer of a
   * read the holder has turned away from meanwhile is `gone`, and its blob gets no address.
   */
  open(load: RecordingLoader, progress?: Progress): Promise<SourceAnswer>;
  /** Gives back what is held and ends a read under way. */
  close(): void;
  /** The address held now, or null. */
  readonly url: string | null;
}

/** A holder for the one recording of a player. `max` is the largest blob it gives an address. */
export function sourceHolder(urls: ObjectUrls = URL, max: number = MAX_PLAY_BYTES): SourceHolder {
  let url: string | null = null;
  let reading: AbortController | null = null;

  function close(): void {
    reading?.abort();
    reading = null;
    if (url !== null) urls.revokeObjectURL(url);
    url = null;
  }

  async function open(load: RecordingLoader, progress: Progress = () => {}): Promise<SourceAnswer> {
    close();
    const mine = new AbortController();
    reading = mine;
    const still = (): boolean => reading === mine;
    // Too large is known before the end: by the size the read names, or by what has come. The read ends there, so
    // that the recording is not taken into the memory first and refused afterwards.
    let refused = false;
    let tooLarge: () => void = () => {};
    const over = new Promise<'too_large'>((resolve) => {
      tooLarge = () => resolve('too_large');
    });
    let blob: Blob | 'too_large';
    try {
      blob = await Promise.race([
        load(mine.signal, (done, total) => {
          if (refused || !still()) return;
          if ((total !== null && total > max) || done > max) {
            refused = true;
            reading = null;
            mine.abort();
            tooLarge();
            return;
          }
          progress(done, total);
        }),
        over,
      ]);
    } catch (error) {
      if (refused) return 'too_large';
      if (!still()) return 'gone';
      reading = null;
      return { failed: error };
    }
    if (blob === 'too_large') return 'too_large';
    if (!still()) return 'gone';
    reading = null;
    if (blob.size > max) return 'too_large';
    url = urls.createObjectURL(blob);
    return { url };
  }

  return {
    open,
    close,
    get url() {
      return url;
    },
  };
}
