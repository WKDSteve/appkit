import { describe, expect, it } from 'vitest';
import { sourceHolder, type RecordingLoader } from './video-source';

/** The addresses given out and given back, in order. */
function urls() {
  const log: string[] = [];
  let n = 0;
  return {
    log,
    createObjectURL: (_blob: Blob): string => {
      n += 1;
      log.push(`create blob:${n}`);
      return `blob:${n}`;
    },
    revokeObjectURL: (url: string): void => {
      log.push(`revoke ${url}`);
    },
  };
}

/** A read the test ends by hand. */
function slow() {
  let resolve!: (blob: Blob) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Blob>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  let signal: AbortSignal | undefined;
  const load: RecordingLoader = (s) => {
    signal = s;
    return promise;
  };
  return { load, resolve, reject, aborted: () => signal?.aborted ?? false };
}

const blob = (size: number): Blob => new Blob([new Uint8Array(size)]);

describe('the recording a player holds', () => {
  it('gets an address, and gives it back when the player closes', async () => {
    const u = urls();
    const holder = sourceHolder(u);
    expect(await holder.open(async () => blob(3))).toEqual({ url: 'blob:1' });
    expect(holder.url).toBe('blob:1');
    holder.close();
    expect(holder.url).toBeNull();
    expect(u.log).toEqual(['create blob:1', 'revoke blob:1']);
    holder.close();
    expect(u.log).toHaveLength(2);
  });

  it('gives the address back when the player turns to another recording', async () => {
    const u = urls();
    const holder = sourceHolder(u);
    await holder.open(async () => blob(1));
    expect(await holder.open(async () => blob(2))).toEqual({ url: 'blob:2' });
    expect(u.log).toEqual(['create blob:1', 'revoke blob:1', 'create blob:2']);
  });

  it('ends a read under way when the player closes: its blob gets no address', async () => {
    const u = urls();
    const holder = sourceHolder(u);
    const read = slow();
    const answer = holder.open(read.load);
    holder.close();
    expect(read.aborted()).toBe(true);
    read.resolve(blob(4));
    expect(await answer).toBe('gone');
    expect(u.log).toEqual([]);
    expect(holder.url).toBeNull();
  });

  it('ends a read under way when the player turns to another recording, whichever answers first', async () => {
    const u = urls();
    const holder = sourceHolder(u);
    const first = slow();
    const one = holder.open(first.load);
    const two = holder.open(async () => blob(2));
    expect(first.aborted()).toBe(true);
    expect(await two).toEqual({ url: 'blob:1' });
    first.reject(new DOMException('aborted', 'AbortError'));
    expect(await one).toBe('gone');
    expect(holder.url).toBe('blob:1');
    expect(u.log).toEqual(['create blob:1']);
  });

  it('says why there is no address: the read failed, or the recording is too large', async () => {
    const u = urls();
    const holder = sourceHolder(u, 10);
    const failed = await holder.open(async () => {
      throw new Error('no such file');
    });
    expect(failed).toEqual({ failed: new Error('no such file') });
    expect(await holder.open(async () => blob(11))).toBe('too_large');
    expect(await holder.open(async () => blob(10))).toEqual({ url: 'blob:1' });
    expect(u.log).toEqual(['create blob:1']);
  });

  it('ends a read as soon as it is known to be too large: by the size it names, or by what has come', async () => {
    const u = urls();
    const holder = sourceHolder(u, 10);
    // the size is named before anything is read: the answer does not wait for the read
    let signal: AbortSignal | undefined;
    const named = await holder.open((s, progress) => {
      signal = s;
      progress(0, 11);
      return new Promise<Blob>(() => {});
    });
    expect(named).toBe('too_large');
    expect(signal?.aborted).toBe(true);
    // no size named: what has come goes over the limit
    const seen: number[] = [];
    const grown = await holder.open(
      (s, progress) => {
        signal = s;
        progress(10, null);
        progress(11, null);
        return new Promise<Blob>(() => {});
      },
      (done) => seen.push(done),
    );
    expect(grown).toBe('too_large');
    expect(signal?.aborted).toBe(true);
    expect(seen).toEqual([10]);
    // exactly the limit is taken
    expect(await holder.open(async (_s, progress) => {
      progress(10, 10);
      return blob(10);
    })).toEqual({ url: 'blob:1' });
    expect(u.log).toEqual(['create blob:1']);
  });

  it('hands on how far a read has come, but not that of a read it turned away from', async () => {
    const holder = sourceHolder(urls());
    const seen: string[] = [];
    let late: ((done: number, total: number | null) => void) | undefined;
    const first = holder.open(
      (_signal, progress) => {
        late = progress;
        progress(1, 10);
        return new Promise<Blob>(() => {});
      },
      (done, total) => seen.push(`${done}/${total}`),
    );
    void first;
    await holder.open(async (_signal, progress) => {
      progress(5, null);
      return blob(1);
    }, (done, total) => seen.push(`second ${done}/${total}`));
    late?.(9, 10);
    expect(seen).toEqual(['1/10', 'second 5/null']);
  });
});
