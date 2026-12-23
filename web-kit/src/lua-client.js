// The page's side of the engine in a worker (lua-worker.js): the parts the page carries, the worker started from them,
// and one request, one answer, matched by an id.
//
// The parts are the worker's script, the WASM of the Lua VM, the Lua sources of the engine and the vim shim, each gzip
// compressed and base64 encoded in a `<script type="application/octet-stream">` of the page (`assemble` of pack.js),
// never fetched: the CSP forbids every request.

import { filesRecord } from './folder-files.js';

/** The ids of the elements that hold the parts (`partIds` of `assemble`). */
export const PART_IDS = Object.freeze(['worker', 'wasm', 'bundle', 'shim']);

/** `Uint8Array.fromBase64` where the browser has it, else null. */
const nativeFromBase64 = Uint8Array.fromBase64 ?? null;

/** base64 -> bytes through `atob`: a string of one character per byte, copied over byte by byte. */
export function base64ByAtob(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * base64 -> bytes: `Uint8Array.fromBase64` where there is one (no string in between, no loop), else `atob`. Both skip
 * the line breaks the packer puts into the text and give the same bytes; `fromBase64` refuses a text that is no base64
 * as `atob` does. `fromBase64` is for a test: null takes the way of a browser without it.
 */
export function base64Bytes(text, fromBase64 = nativeFromBase64) {
  return fromBase64 ? fromBase64.call(Uint8Array, text) : base64ByAtob(text);
}

/**
 * gzip -> bytes. The bytes go into the decompression as the one chunk of a stream made here: a `Blob` around them would
 * be one more copy, and in Chrome its stream is read back from the browser's blob store piece by piece.
 */
export async function gunzip(bytes) {
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return new Uint8Array(await new Response(source.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/** gzip + base64 -> bytes. */
export function unpack(base64) {
  return gunzip(base64Bytes(base64));
}

/**
 * Unpack the four parts. `read(id)` gives the text of the element `id`, or null when it is not there. A missing part is
 * an error that names it: the page cannot start without any of them.
 */
export async function loadParts(read) {
  // The text of each part is read (and a missing one named) before any of them is unpacked.
  const texts = PART_IDS.map((id) => {
    const text = read(id);
    // A look for the first character that is not white space; `trim()` would make another string of the whole part.
    if (text === null || !/\S/.test(text)) throw new Error(`the page lacks its part "${id}"`);
    return text;
  });
  const [worker, wasm, bundle, shim] = await Promise.all(texts.map(unpack));
  const decoder = new TextDecoder();
  const parsed = JSON.parse(decoder.decode(bundle));
  if (typeof parsed?.modules !== 'object' || parsed.modules === null || typeof parsed.engine?.commit !== 'string') {
    throw new Error('the part "bundle" is not an engine bundle');
  }
  return { worker: decoder.decode(worker), wasm: wasm.buffer, bundle: parsed, shim: decoder.decode(shim) };
}

/**
 * The worker, started from a blob. A classic one: a module worker from a blob does not start on a page opened from disk.
 * The address of the blob stays: the browser fetches the script after the constructor returns. Under Trusted Types the
 * app gives `workerUrl(blob, URL)`, which makes the address and answers the value of its own policy.
 */
export function startBlobWorker(source, host, workerUrl = (blob, urls) => urls.createObjectURL(blob)) {
  return new host.Worker(workerUrl(new host.Blob([source], { type: 'text/javascript' }), host.URL), { type: 'classic' });
}

export class WorkerClient {
  #port;
  #pending = new Map();
  #starting = null;
  #next = 1;
  #closed = false;

  constructor(port) {
    /** Log lines of the engine (vim.notify, errors of scheduled callbacks). */
    this.onLog = () => {};
    this.#port = port;
    port.onmessage = (event) => this.#receive(event.data);
    // A script that does not run, or an error outside of an answer: nobody answers what waits, so it is told here.
    port.onerror = (event) => this.#rejectAll(new Error(`the worker failed: ${event?.message || 'no reason given'}`));
  }

  #receive(reply) {
    if (reply.type === 'log') {
      this.onLog(reply.level, reply.message);
    } else if (reply.type === 'ready') {
      this.#starting?.resolve(reply.ms);
      this.#starting = null;
    } else if (reply.id === undefined) {
      // An error without an id: the answer to `init` (or something the worker could not attribute).
      if (this.#starting) {
        this.#starting.reject(new Error(reply.message));
        this.#starting = null;
      } else {
        this.onLog(3, reply.message);
      }
    } else {
      const waiting = this.#pending.get(reply.id);
      this.#pending.delete(reply.id);
      if (reply.type === 'error') waiting?.reject(new Error(reply.message));
      else waiting?.resolve(reply);
    }
  }

  async #ask(expected, message) {
    if (this.#closed) throw new Error('the worker is closed');
    const id = this.#next++;
    const reply = await new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        this.#port.postMessage({ ...message, id });
      } catch (error) {
        // A message that cannot be copied is never answered.
        this.#pending.delete(id);
        reject(error);
      }
    });
    if (reply.type !== expected) throw new Error(`unexpected reply ${reply.type}`);
    return reply;
  }

  /**
   * Start the engine in the worker. Resolves with the milliseconds it took. The WASM moves to the worker (it is not
   * copied): `wasm` is empty afterwards.
   */
  init(options) {
    if (this.#closed) return Promise.reject(new Error('the worker is closed'));
    if (this.#starting) return Promise.reject(new Error('the engine is already starting'));
    return new Promise((resolve, reject) => {
      // Sent first: a WASM that was moved away already throws here, and then nothing is starting.
      this.#port.postMessage({ type: 'init', ...options }, [options.wasm]);
      this.#starting = { resolve, reject };
    });
  }

  /** Put a folder into the VM at `root`, replacing what was there. Resolves with the number of files. */
  async mount(root, files) {
    return (await this.#ask('mounted', { type: 'mount', root, files: filesRecord(entriesOf(files)) })).files;
  }

  /** One method of the engine. A refusal of the engine is a result with a `code`, not a throw. */
  async call(method, request, options) {
    const { text, code } = await this.#ask('result', { type: 'call', method, request, options });
    return { text, code };
  }

  /** What the engine changed in the mounted folder since the mount (or since the last `accept`). */
  async changes() {
    return (await this.#ask('changes', { type: 'changes' })).changes;
  }

  /** What the engine changed, with the bytes of each file it added or changed: the input of the write-back. */
  async pendingFiles() {
    const { changes, files } = await this.#ask('pending', { type: 'pending' });
    return { changes, files: new Map(Object.entries(files)) };
  }

  /**
   * These changes are in the folder now: they are the loaded state, other changes stay pending. Taken over is what the
   * VM holds at that moment, so no call that changes a file may run between `pendingFiles` and `accept`.
   */
  async accept(changes) {
    await this.#ask('accepted', { type: 'accept', changes });
  }

  /** Put files (name -> bytes) into the upload folder of the VM (`uploadDir` of `init`). */
  async stage(files) {
    await this.#ask('staged', { type: 'stage', files: filesRecord(entriesOf(files)) });
  }

  /** Take files out of the upload folder of the VM again. */
  async unstage(names) {
    await this.#ask('staged', { type: 'unstage', names });
  }

  #rejectAll(error) {
    for (const waiting of this.#pending.values()) waiting.reject(error);
    this.#pending.clear();
    this.#starting?.reject(error);
    this.#starting = null;
  }

  /** Reject everything that waits, and ask nothing more. Ending the worker (`terminate`) stays with who started it. */
  close() {
    this.#closed = true;
    this.#rejectAll(new Error('the worker is closed'));
    this.#port.onmessage = null;
    this.#port.onerror = null;
  }
}

const entriesOf = (files) => (files instanceof Map ? files : Object.entries(files));
