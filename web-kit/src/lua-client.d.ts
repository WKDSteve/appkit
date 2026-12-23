// The types of lua-client.js: the parts a page carries, the worker started from them, and its client.

import type { FolderChanges } from './folder-files.js';
import type { CallResult, EngineBundle } from './lua-vm.js';
import type { EngineInit, WorkerRequest } from './lua-worker.js';

export interface EngineParts {
  /** The classic script of the worker (`workerSource` of worker-source.js). */
  worker: string;
  wasm: ArrayBuffer;
  bundle: EngineBundle;
  shim: string;
}

/** The ids of the elements that hold the parts (`partIds` of `assemble`): worker, wasm, bundle, shim. */
export const PART_IDS: readonly string[];

type Bytes = Uint8Array<ArrayBuffer>;

/** base64 -> bytes over `atob`, for a browser without `Uint8Array.fromBase64`. */
export function base64ByAtob(text: string): Bytes;
/** base64 -> bytes: `Uint8Array.fromBase64` where there is one, else `atob`; `fromBase64` (null: none) is for a test. */
export function base64Bytes(text: string, fromBase64?: ((text: string) => Bytes) | null): Bytes;
export function gunzip(bytes: Bytes): Promise<Bytes>;
/** gzip + base64 -> bytes. */
export function unpack(base64: string): Promise<Bytes>;
/** Unpack the four parts; `read(id)` gives the text of the element, or null. A missing part is an error that names it. */
export function loadParts(read: (id: string) => string | null): Promise<EngineParts>;

/** What `startBlobWorker` needs of the browser: `window`. */
export interface WorkerHost<W = Worker> {
  Blob: typeof Blob;
  URL: Pick<typeof URL, 'createObjectURL'>;
  Worker: new (url: string, options?: { type?: 'classic' | 'module' }) => W;
}

/**
 * The classic worker, started from a blob. Under Trusted Types `workerUrl` makes the address and answers the value of
 * the app's own policy (typed as the string it stands for).
 */
export function startBlobWorker<W = Worker>(
  source: string,
  host: WorkerHost<W>,
  workerUrl?: (blob: Blob, urls: Pick<typeof URL, 'createObjectURL'>) => string,
): W;

/**
 * What the client needs of a `Worker`; a test passes a plain object. The events are `any`: a `Worker` takes a whole
 * `MessageEvent` and `ErrorEvent`, of which `data` (a `WorkerReply`) and `message` are read.
 */
export interface PortLike {
  /** `transfer`: buffers that move to the worker instead of being copied. */
  postMessage(message: WorkerRequest, transfer?: Transferable[]): void;
  onmessage: ((event: any) => void) | null;
  onerror?: ((event: any) => void) | null;
}

type Files = ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>;

export class WorkerClient {
  constructor(port: PortLike);
  /** Log lines of the engine (vim.notify, errors of scheduled callbacks). */
  onLog: (level: number, message: string) => void;
  /** Start the engine; resolves with the milliseconds it took. The WASM moves to the worker: `wasm` is empty after. */
  init(options: EngineInit): Promise<number>;
  /** Put a folder into the VM at `root`, replacing what was there. Resolves with the number of files. */
  mount(root: string, files: Files): Promise<number>;
  /** One method of the engine. A refusal of the engine is a result with a `code`, not a throw. */
  call(method: string, request: string | null, options?: Record<string, unknown>): Promise<CallResult>;
  changes(): Promise<FolderChanges>;
  /** What the engine changed, with the bytes of each file it added or changed: the input of the write-back. */
  pendingFiles(): Promise<{ changes: FolderChanges; files: Map<string, Uint8Array> }>;
  /** These changes are in the folder now. No call that changes a file may run between `pendingFiles` and `accept`. */
  accept(changes: FolderChanges): Promise<void>;
  /** Put files (name -> bytes) into the upload folder of the VM (`uploadDir` of `init`). */
  stage(files: Files): Promise<void>;
  unstage(names: string[]): Promise<void>;
  /** Reject everything that waits, and ask nothing more. The worker itself is ended by who started it. */
  close(): void;
}
