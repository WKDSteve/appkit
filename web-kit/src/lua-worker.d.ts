// The types of lua-worker.js: the engine in a worker, and the messages between it and the page (lua-client.js).

import type { FolderChanges } from './folder-files.js';
import type { EngineBundle, EngineDoor, VmFactory } from './lua-vm.js';

/** The address the VM's loader asks for its WASM; the worker answers it from the bytes of `init`. */
export const WASM_URL: string;

/** What the engine needs to start. */
export interface EngineInit {
  /** The WASM of the VM (wasmoon's `glue.wasm`). */
  wasm: ArrayBuffer;
  bundle: EngineBundle;
  /** The text of the vim shim. */
  shim: string;
  door: EngineDoor;
  env?: Record<string, string>;
  /** A folder of the VM outside of the mounted one where files of the page wait for the engine (`stage`). */
  uploadDir?: string;
}

export type WorkerRequest =
  | ({ type: 'init' } & EngineInit)
  /** Replace the folder at `root` (an absolute folder inside the VM) with `files` (path relative to it -> bytes). */
  | { type: 'mount'; id: number; root: string; files: Record<string, Uint8Array> }
  | { type: 'changes'; id: number }
  /** What the engine changed, with the bytes of every file it added or changed (the write-back writes them). */
  | { type: 'pending'; id: number }
  /** The page wrote exactly these changes to the folder: they are the loaded state now, others stay pending. */
  | { type: 'accept'; id: number; changes: FolderChanges }
  | { type: 'call'; id: number; method: string; request: string | null; options?: Record<string, unknown> }
  /** Files for the engine to take (`uploadDir`, name -> bytes); `unstage` takes them away again. */
  | { type: 'stage'; id: number; files: Record<string, Uint8Array> }
  | { type: 'unstage'; id: number; names: string[] };

export type WorkerReply =
  | { type: 'ready'; ms: number }
  | { type: 'result'; id: number; text: string; code: string | null; ms: number }
  | { type: 'mounted'; id: number; files: number; ms: number }
  | { type: 'changes'; id: number; changes: FolderChanges }
  | { type: 'pending'; id: number; changes: FolderChanges; files: Record<string, Uint8Array> }
  | { type: 'accepted'; id: number }
  | { type: 'staged'; id: number }
  | { type: 'log'; level: number; message: string }
  | { type: 'error'; id?: number; message: string };

/** The part of a worker's `self` that is used. */
export interface WorkerScope {
  fetch: typeof fetch;
  postMessage(message: WorkerReply): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
}

/** Let `fetch(WASM_URL)` answer with `bytes`, without a request. */
export function serveEmbeddedWasm(scope: { fetch: typeof fetch }, bytes: ArrayBuffer): void;
/** Answer the messages of `scope`; `factory` makes the VM's factory for the address of its WASM. */
export function startWorker(scope: WorkerScope, options: { factory: (wasmUrl: string) => VmFactory }): void;
