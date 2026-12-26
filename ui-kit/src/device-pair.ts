// Pairing without a code for a page that a phone installs (docs/MOBILE.md of appkit): the `PairAsker` of
// `PairAsk.svelte` in the browser. The page asks its own hub (through the tailnet), shows the number both sides
// compute, and keeps the new keys apart from those in use until the person says their PC accepted it. The private keys
// are non-extractable; what is kept over a reload is them, the id of the request and the number.

import { ApiError, failure, PLAIN } from './client';
import { makeKeys, publicKeyHex, type DeviceDeps } from './device';
import type { PairAsker, PairView } from './PairAsk.svelte';

/** An open request as it is kept. */
export interface PendingRecord {
  request: string;
  hub: string;
  name: string;
  number: string;
  keys: CryptoKeyPair;
  confirmKeys: CryptoKeyPair;
  /** Until when this is of use, in milliseconds since 1970. */
  until: number;
  /** The id the hub gave, while the person has not answered. */
  device?: string;
  /** Which `ask` this is, of any tab; `request` is empty until the hub took it. */
  begun: string;
  /** The device id in use when this was asked; once another one is (a code was used meanwhile), this is void. */
  over: string | null;
}

export interface PendingStore {
  load(): Promise<PendingRecord | null>;
  save(record: PendingRecord): Promise<void>;
  clear(): Promise<void>;
}

/** Five minutes for the decision and five for fetching it (`appkit-hub`). */
const ASK_MS = 600_000;
/** How long the question after an approval waits: the device is on the PC by then. */
const CONFIRM_MS = 24 * 60 * 60_000;
const ID = /^[0-9a-f]{32}$/;

/** The one spelling of an origin, as `canonical_origin` of appkit-core writes it; null for what it refuses. */
export function canonicalOrigin(text: string): string | null {
  const parts = /^(https?):\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+?)\.?(?::([0-9]+))?\/?$/.exec(text.toLowerCase());
  if (!parts) return null;
  const [, scheme, host, digits] = parts as unknown as [string, string, string, string | undefined];
  if (host.endsWith('.')) return null;
  const standard = scheme === 'https' ? 443 : 80;
  const port = digits === undefined ? standard : Number(digits);
  if (port === 0 || port > 65535) return null;
  return port === standard ? `${scheme}://${host}` : `${scheme}://${host}:${port}`;
}

/** Each field with its length in bytes (u32, big-endian) in front, so that no value slides into the next. */
async function digest(subtle: SubtleCrypto, fields: readonly string[]): Promise<Uint8Array> {
  const encoded = fields.map((f) => new TextEncoder().encode(f));
  const data = new Uint8Array(encoded.reduce((sum, f) => sum + 4 + f.length, 0));
  const view = new DataView(data.buffer);
  let at = 0;
  for (const field of encoded) {
    view.setUint32(at, field.length);
    data.set(field, at + 4);
    at += 4 + field.length;
  }
  return new Uint8Array(await subtle.digest('SHA-256', data));
}

export interface Offer {
  name: string;
  key: string;
  /** Empty: no key that confirms. */
  confirmKey: string;
  rPhone: string;
}

export async function commitment(subtle: SubtleCrypto, o: Offer): Promise<string> {
  const hash = await digest(subtle, ['appkit-pair-commit/1', o.name, o.key, o.confirmKey, o.rPhone]);
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The six digits both sides show. */
export async function comparisonNumber(subtle: SubtleCrypto, origin: string, hub: string, o: Offer, rHub: string): Promise<string> {
  const hash = await digest(subtle, ['appkit-pair-compare/1', origin, hub, o.name, o.key, o.confirmKey, o.rPhone, rHub]);
  const first = new DataView(hash.buffer).getBigUint64(0);
  return String(first % 1_000_000n).padStart(6, '0');
}

export interface PairAskDeps extends DeviceDeps {
  pending: PendingStore;
  /** What orders the tabs of this origin; `navigator.locks` when not given. */
  locks?: Pick<LockManager, 'request'>;
  now?: () => number;
}

function hex16(doc: Record<string, unknown>, field: string): string {
  const value = doc[field];
  if (typeof value !== 'string' || !ID.test(value)) throw new ApiError(502, 'bad_reply', `no ${field}`);
  return value;
}

/** The `PairAsker` of a page: it asks the hub at its own origin. */
export function browserPairAsker(deps: PairAskDeps): PairAsker {
  const now = deps.now ?? Date.now;

  async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
    const response = await deps.fetchFn(`${deps.base ?? ''}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...PLAIN,
    });
    if (!response.ok) throw await failure(response);
    return (await response.json()) as Record<string, unknown>;
  }

  const view = (p: PendingRecord): PairView => ({
    state: p.device === undefined ? 'waiting' : 'confirm',
    name: p.name,
    number: p.number,
  });

  // The steps on the kept request run one after another, over all tabs, and none waits for the hub while it holds
  // that order: a cancel or a new request does not wait, and the answer to the old request then changes nothing.
  const locks = deps.locks ?? globalThis.navigator?.locks;
  let last: Promise<unknown> = Promise.resolve();
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    if (locks) return locks.request('appkit-device-pending', work) as Promise<T>;
    const next = last.then(work);
    last = next.catch(() => undefined);
    return next;
  }

  async function open(): Promise<PendingRecord | 'gone' | null> {
    const kept = await deps.pending.load();
    // Nothing, or an `ask` that the hub has not taken yet.
    if (kept === null || kept.request === '') return null;
    // The device record was saved and the question not forgotten (the page ended in between): nothing is left to ask.
    const current = (await deps.store.load())?.id ?? null;
    const settled = kept.device !== undefined && current === kept.device;
    const superseded = settled || current !== kept.over;
    if (!superseded && now() < kept.until) return kept;
    await deps.pending.clear();
    return superseded ? null : 'gone';
  }

  const shown = (kept: PendingRecord | 'gone' | null): PairView =>
    kept === null ? { state: 'none' } : kept === 'gone' ? { state: 'gone' } : view(kept);

  return {
    kept: () => inOrder(async () => shown(await open())),

    async ask(name) {
      const origin = canonicalOrigin(deps.origin);
      if (origin === null) throw new ApiError(0, 'bad_origin', 'not an address of a hub');
      const keys = await makeKeys(deps.subtle);
      const confirmKeys = await makeKeys(deps.subtle);
      const random = crypto.getRandomValues(new Uint8Array(16));
      const offer: Offer = {
        name: name.trim(),
        key: await publicKeyHex(deps.subtle, keys),
        confirmKey: await publicKeyHex(deps.subtle, confirmKeys),
        rPhone: [...random].map((b) => b.toString(16).padStart(2, '0')).join(''),
      };
      const begun = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const over = (await deps.store.load())?.id ?? null;
      const draft: PendingRecord = { request: '', hub: '', name: offer.name, number: '', keys, confirmKeys, until: now() + ASK_MS, begun, over };
      // Kept before the hub hears of it: a page that cannot keep anything fails here (`no_storage`), not after the PC
      // took the request; and a cancel or another `ask`, of any tab, takes this draft away.
      await inOrder(() => deps.pending.save(draft));
      // The commitment first: the hub says its part before it knows ours.
      const asked = await post('/auth/device/request', { commit: await commitment(deps.subtle, offer) });
      const request = hex16(asked, 'request');
      const hub = hex16(asked, 'hub');
      const rHub = hex16(asked, 'r_hub');
      await post('/auth/device/request/reveal', {
        request,
        name: offer.name,
        key: offer.key,
        confirm_key: offer.confirmKey,
        r_phone: offer.rPhone,
      });
      const record: PendingRecord = {
        request,
        hub,
        name: offer.name,
        number: await comparisonNumber(deps.subtle, origin, hub, offer, rHub),
        keys,
        confirmKeys,
        until: now() + ASK_MS,
        begun,
        over,
      };
      return inOrder(async () => {
        // Given up or begun anew meanwhile.
        if ((await deps.pending.load())?.begun !== begun) return shown(await open());
        await deps.pending.save(record);
        return shown(await open());
      });
    },

    async check() {
      const before = await inOrder(open);
      if (before === null || before === 'gone' || before.device !== undefined) return shown(before);
      let doc: Record<string, unknown>;
      try {
        doc = await post('/auth/device/request/status', { request: before.request });
      } catch (error) {
        if (error instanceof ApiError && error.status === 429) return view(before);
        throw error;
      }
      return inOrder(async () => {
        const kept = await open();
        if (kept === null || kept === 'gone' || kept.request !== before.request || kept.device !== undefined) return shown(kept);
        if (doc['status'] === 'waiting') return view(kept);
        if (doc['status'] === 'approved') {
          if (doc['hub'] !== kept.hub) {
            await deps.pending.clear();
            throw new ApiError(502, 'other_hub', 'another hub');
          }
          const approved = { ...kept, device: hex16(doc, 'device'), until: now() + CONFIRM_MS };
          await deps.pending.save(approved);
          return view(approved);
        }
        if (doc['status'] !== 'denied' && doc['status'] !== 'gone') throw new ApiError(502, 'bad_reply', 'no status');
        await deps.pending.clear();
        return { state: doc['status'] };
      });
    },

    confirm: (yes, number) =>
      inOrder(async () => {
        const kept = await open();
        if (kept === null || kept === 'gone' || kept.device === undefined || kept.number !== number) return false;
        // Only yes replaces the keys in use.
        if (yes) await deps.store.save({ id: kept.device, keys: kept.keys, confirmKeys: kept.confirmKeys });
        await deps.pending.clear();
        return true;
      }),

    cancel: () => inOrder(() => deps.pending.clear()),
  };
}

/** The open request in IndexedDB of this origin, in a database of its own beside the device record. */
export function indexedDbPendingStore(factory: IDBFactory | undefined, name = 'appkit-device-pending'): PendingStore {
  function done<T>(r: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
    if (!factory) return null;
    const opening = factory.open(name, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('pending');
    const db = await done(opening);
    try {
      return await done(work(db.transaction('pending', mode).objectStore('pending')));
    } finally {
      db.close();
    }
  }
  return {
    load: async () => ((await run('readonly', (s) => s.get('open'))) as PendingRecord | undefined) ?? null,
    save: async (record) => {
      if (!factory) throw new ApiError(0, 'no_storage', 'this browser keeps nothing (a private window?)');
      await run('readwrite', (s) => s.put(record, 'open'));
    },
    clear: async () => void (await run('readwrite', (s) => s.delete('open'))),
  };
}
