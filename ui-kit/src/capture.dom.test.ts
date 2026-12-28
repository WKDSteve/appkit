// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  frameOf,
  playing,
  policyOf,
  screenBlocked,
  screenFrame,
  settled,
  SETTLE_FALLBACK_MS,
  SETTLE_FRAMES,
  SETTLE_MAX_MS,
  stopStream,
} from './capture';

const devices = { getDisplayMedia: async () => ({}) as MediaStream };

describe('whether a picture of the screen can be asked for', () => {
  it('needs a browser that can and a policy that allows it, and names which of the two is missing', () => {
    expect(screenBlocked({ devices, allows: () => true })).toBeNull();
    expect(screenBlocked({ devices: undefined, allows: () => true })).toBe('unsupported');
    expect(screenBlocked({ devices: {}, allows: () => true })).toBe('unsupported');
    const asked: string[] = [];
    expect(screenBlocked({ devices, allows: (f) => (asked.push(f), false) })).toBe('policy');
    expect(asked).toEqual(['display-capture']);
  });

  it('reads the policy under both of its names, and takes a browser that cannot be asked to allow', () => {
    const no = { allowsFeature: () => false };
    expect(policyOf({ featurePolicy: no })('camera')).toBe(false);
    expect(policyOf({ permissionsPolicy: no, featurePolicy: { allowsFeature: () => true } })('camera')).toBe(false);
    expect(policyOf({})('camera')).toBe(true);
    const throwing = { allowsFeature: () => { throw new TypeError('unknown feature'); } };
    expect(policyOf({ featurePolicy: throwing })('camera')).toBe(true);
  });
});

describe('stopStream', () => {
  it('ends every track, and takes no stream for nothing to do', () => {
    const stopped: string[] = [];
    const stream = { getTracks: () => [{ stop: () => stopped.push('a') }, { stop: () => stopped.push('b') }] } as unknown as MediaStream;
    stopStream(stream);
    expect(stopped).toEqual(['a', 'b']);
    stopStream(null);
    stopStream(undefined);
  });
});

describe('frameOf', () => {
  afterEach(() => vi.restoreAllMocks());
  const video = (videoWidth: number, videoHeight: number) => ({ videoWidth, videoHeight }) as HTMLVideoElement;

  it('is what the video shows, in its own size, as a PNG', async () => {
    const drawImage = vi.fn();
    const png = new Blob(['p'], { type: 'image/png' });
    const sizes: number[][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, type) {
      sizes.push([this.width, this.height]);
      done(type === 'image/png' ? png : null);
    });
    const shown = video(4, 2);
    expect(await frameOf(shown)).toBe(png);
    expect(sizes).toEqual([[4, 2]]);
    expect(drawImage).toHaveBeenCalledWith(shown, 0, 0, 4, 2);
  });

  it('is none of a stream that shows nothing yet, and none when the browser makes no picture', async () => {
    await expect(frameOf(video(0, 0))).rejects.toThrow('no picture yet');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => undefined } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(null));
    await expect(frameOf(video(4, 2))).rejects.toThrow('no picture');
  });
});

describe('playing', () => {
  afterEach(() => vi.useRealTimers());
  const double = () => {
    const target = new EventTarget();
    return Object.assign(target, { videoWidth: 0, readyState: 0, muted: false, srcObject: null, play: async () => undefined });
  };

  it('is done when the video has a picture', async () => {
    const video = double();
    const done = playing(video as unknown as HTMLVideoElement, {} as MediaStream);
    Object.assign(video, { videoWidth: 4, readyState: 2 });
    video.dispatchEvent(new Event('loadeddata'));
    await done;
    expect(video.muted).toBe(true);
  });

  it('gives up on a stream that shows nothing', async () => {
    vi.useFakeTimers();
    const done = expect(playing(double() as unknown as HTMLVideoElement, {} as MediaStream, 50)).rejects.toThrow('shows nothing');
    await vi.advanceTimersByTimeAsync(50);
    await done;
  });
});

describe('settled (a screenshot waits until the browser\'s picker is gone)', () => {
  afterEach(() => vi.useRealTimers());
  /** A video double whose frames come when the test says so. */
  function frames() {
    const waiting: (() => void)[] = [];
    const cancelled: number[] = [];
    const video = {
      requestVideoFrameCallback: (callback: () => void) => waiting.push(callback),
      cancelVideoFrameCallback: (handle: number) => void cancelled.push(handle),
    };
    const show = () => waiting.shift()?.();
    return { video, show, waiting, cancelled };
  }
  const state = (p: Promise<void>) => {
    const s = { done: false };
    void p.then(() => (s.done = true));
    return s;
  };

  it('waits for the frames after the first one, then resolves', async () => {
    vi.useFakeTimers();
    const { video, show } = frames();
    const s = state(settled(video));
    for (let i = 1; i < SETTLE_FRAMES; i += 1) {
      show();
      await Promise.resolve();
      expect(s.done).toBe(false);
    }
    show();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.done).toBe(true);
  });

  it('a screen that sends no frame is taken after the longest wait, and its callback is cancelled', async () => {
    vi.useFakeTimers();
    const { video, cancelled } = frames();
    const s = state(settled(video));
    await vi.advanceTimersByTimeAsync(SETTLE_MAX_MS - 1);
    expect(s.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.done).toBe(true);
    expect(cancelled).toHaveLength(1);
  });

  it('a browser without requestVideoFrameCallback waits a short fixed time', async () => {
    vi.useFakeTimers();
    const s = state(settled({}));
    await vi.advanceTimersByTimeAsync(SETTLE_FALLBACK_MS - 1);
    expect(s.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.done).toBe(true);
  });

  it('screenFrame takes the picture only once the shared screen has settled, never the first frame', async () => {
    const order: string[] = [];
    let release = () => {};
    const video = {} as HTMLVideoElement;
    const taken = screenFrame(video, {} as MediaStream, {
      play: async () => void order.push('play'),
      settle: () => new Promise<void>((resolve) => { order.push('settle'); release = resolve; }),
      frame: async () => { order.push('frame'); return new Blob(['png']); },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['play', 'settle']);
    release();
    await taken;
    expect(order).toEqual(['play', 'settle', 'frame']);
  });
});
