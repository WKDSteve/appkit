// A picture of the screen, taken in the page to attach it somewhere (the hub side of a file is `upload.rs` of
// appkit-hub): whether the page may ask for one at all, and one frame of what the person chose to show, taken only once
// the browser's own picker is gone. The same parts turn a camera's stream into a picture. What is asked, what a failure
// is told as and where the picture goes is the app's.

/** Why a capture cannot be started: the browser cannot, or the policy of the page (the hub's) does not let it. */
export type Blocked = 'unsupported' | 'policy';

/** The policy of a document: Chrome's `featurePolicy`, or the newer name of it. */
interface PolicyHolder {
  permissionsPolicy?: { allowsFeature?: (feature: string) => boolean };
  featurePolicy?: { allowsFeature?: (feature: string) => boolean };
}

/**
 * Whether the policy of `doc` lets the page use a feature (`camera`, `microphone`, `display-capture`). A browser that
 * cannot be asked about its policy (Firefox) is taken to allow: the capture is tried, and what the browser refuses is
 * told then.
 */
export function policyOf(doc: object): (feature: string) => boolean {
  const { permissionsPolicy, featurePolicy } = doc as PolicyHolder;
  const policy = permissionsPolicy ?? featurePolicy;
  return (feature) => {
    try {
      return typeof policy?.allowsFeature === 'function' ? policy.allowsFeature(feature) : true;
    } catch {
      return true;
    }
  };
}

/** What a picture of the screen needs of the browser; a double in a test. */
export interface ScreenEnv {
  /** `navigator.mediaDevices`, or undefined where the browser has none (a page without a secure context). */
  devices: Partial<Pick<MediaDevices, 'getDisplayMedia'>> | undefined;
  /** Whether the policy of the page lets it use a feature (`policyOf(document)`). */
  allows: (feature: string) => boolean;
}

/** Whether a picture of the screen can be asked for, and why not. `null`: the page may ask, the person can say no. */
export function screenBlocked(env: ScreenEnv): Blocked | null {
  if (typeof env.devices?.getDisplayMedia !== 'function') return 'unsupported';
  return env.allows('display-capture') ? null : 'policy';
}

/** Every track of a stream ended: the camera's light goes out, the browser's "sharing" bar goes. */
export function stopStream(stream: MediaStream | null | undefined): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

/**
 * One picture of what `video` shows now, as a PNG. The element must be playing the stream; a stream that has no
 * picture yet (no size) is none.
 */
export function frameOf(video: HTMLVideoElement): Promise<Blob> {
  const { videoWidth: width, videoHeight: height } = video;
  if (width === 0 || height === 0) return Promise.reject(new Error('the stream has no picture yet'));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) return Promise.reject(new Error('no canvas'));
  context.drawImage(video, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/png');
  });
}

/** `video` plays `stream` and has a picture: resolved when its size is known, rejected after `timeout` ms. */
export function playing(video: HTMLVideoElement, stream: MediaStream, timeout = 5000): Promise<void> {
  video.srcObject = stream;
  video.muted = true;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the stream shows nothing')), timeout);
    const check = (): void => {
      if (video.videoWidth > 0 && video.readyState >= 2) {
        clearTimeout(timer);
        video.removeEventListener('loadeddata', check);
        video.removeEventListener('resize', check);
        resolve();
      }
    };
    video.addEventListener('loadeddata', check);
    video.addEventListener('resize', check);
    void video.play().then(check, () => undefined);
    check();
  });
}

/** The frames a shared screen shows before its picture is taken (`settled`): the browser's picker is gone by then. */
export const SETTLE_FRAMES = 3;
/** The longest wait for those frames: a screen that does not change sends none, and the picture is taken anyway. */
export const SETTLE_MAX_MS = 600;
/** The wait of a browser without `requestVideoFrameCallback` (Baseline only newly: Firefox 132, 2024-10). */
export const SETTLE_FALLBACK_MS = 300;

/** What `settled` needs of a video: the frame callback is looked for, not assumed. */
export interface SettleVideo {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
}

/**
 * A shared screen has left the browser's picker behind: resolved after `frames` new frames of `video`, or after `max`
 * ms when the screen sends none (nothing changes on it), or after `fallback` ms in a browser without
 * `requestVideoFrameCallback`. The first frame of a stream from `getDisplayMedia` is made while Chrome still shows its
 * dialog "Choose what to share": taken at once, the picture of the whole screen is that dialog.
 */
export function settled(
  video: SettleVideo,
  { frames = SETTLE_FRAMES, max = SETTLE_MAX_MS, fallback = SETTLE_FALLBACK_MS } = {},
): Promise<void> {
  return new Promise((resolve) => {
    const ask = video.requestVideoFrameCallback;
    if (typeof ask !== 'function') {
      setTimeout(resolve, fallback);
      return;
    }
    let seen = 0;
    let handle = 0;
    const timer = setTimeout(() => {
      video.cancelVideoFrameCallback?.call(video, handle);
      resolve();
    }, max);
    const next = (): void => {
      seen += 1;
      if (seen >= frames) {
        clearTimeout(timer);
        resolve();
        return;
      }
      handle = ask.call(video, next);
    };
    handle = ask.call(video, next);
  });
}

/** The parts `screenFrame` takes, replaceable in a test. */
export interface ScreenSteps {
  play: (video: HTMLVideoElement, stream: MediaStream) => Promise<void>;
  settle: (video: HTMLVideoElement) => Promise<void>;
  frame: (video: HTMLVideoElement) => Promise<Blob>;
}

/** One picture of a shared screen: `video` plays `stream`, waits until the picker is gone (`settled`), then the frame. */
export async function screenFrame(
  video: HTMLVideoElement,
  stream: MediaStream,
  steps: ScreenSteps = { play: playing, settle: (v) => settled(v), frame: frameOf },
): Promise<Blob> {
  await steps.play(video, stream);
  await steps.settle(video);
  return steps.frame(video);
}
