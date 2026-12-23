// The types of worker-source.js: the script of the engine's worker, at build time (Node).

/** A module of plain JavaScript as a part of a classic script: without its imports and exports. Throws on what is left. */
export function classic(js: string): string;
/** The modules of the kit the worker is made of, in order. */
export const WORKER_MODULES: readonly string[];
/** The worker's script; `loader` is the text of wasmoon's `dist/index.js`, which the app brings. */
export function workerSource(options: { loader: string }): string;
