import { describe, expect, it } from 'vitest';
import type { DeviceRecord, DeviceRecordStore } from './device';
import { browserPairAsker, canonicalOrigin, commitment, comparisonNumber, indexedDbPendingStore, type PendingRecord, type PendingStore } from './device-pair';
import golden from './pair-compare.golden.json';

// Node's WebCrypto, the same API as the browser's.
const subtle = globalThis.crypto.subtle;
const ORIGIN = 'https://pc.example.ts.net';
const HUB = '00112233445566778899aabbccddeeff';
const R_HUB = 'b2'.repeat(16);
const DEVICE = 'c3'.repeat(16);

function box<T>(): { value: T | null; load(): Promise<T | null>; save(r: T): Promise<void>; clear(): Promise<void> } {
  const b = {
    value: null as T | null,
    load: async () => b.value,
    save: async (r: T) => void (b.value = r),
    clear: async () => void (b.value = null),
  };
  return b;
}

/** A hub as far as these routes go: it keeps the commitment and computes the number from what is revealed. */
function phone(start = 1000) {
  const state = { now: start, status: 'waiting', number: '', commit: '', paths: [] as string[], asked: 0, meanwhile: async () => {}, atReveal: async () => {} };
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const path = String(url);
    const body = JSON.parse(String(init?.body)) as Record<string, string>;
    state.paths.push(path);
    const reply = (doc: unknown) => new Response(JSON.stringify(doc), { status: 200 });
    if (path === '/auth/device/request') {
      state.commit = body['commit']!;
      state.asked += 1;
      return reply({ request: state.asked.toString(16).padStart(32, '0'), hub: HUB, r_hub: R_HUB });
    }
    if (path === '/auth/device/request/reveal') {
      const offer = { name: body['name']!, key: body['key']!, confirmKey: body['confirm_key']!, rPhone: body['r_phone']! };
      expect(await commitment(subtle, offer)).toBe(state.commit);
      state.number = await comparisonNumber(subtle, ORIGIN, HUB, offer, R_HUB);
      const atReveal = state.atReveal;
      state.atReveal = async () => {};
      await atReveal();
      return reply({ status: 'waiting' });
    }
    const answer = reply({ status: state.status, device: DEVICE, hub: HUB });
    const meanwhile = state.meanwhile;
    state.meanwhile = async () => {};
    await meanwhile();
    return answer;
  };
  const store = box<DeviceRecord>() satisfies DeviceRecordStore;
  const pending = box<PendingRecord>() satisfies PendingStore;
  // As after a reload: a new asker over the same stores.
  // What `navigator.locks` does for the tabs of one origin.
  let last: Promise<unknown> = Promise.resolve();
  const locks = {
    request: (_name: string, work: () => Promise<unknown>) => {
      const next = last.then(work);
      last = next.catch(() => undefined);
      return next;
    },
  } as unknown as Pick<LockManager, 'request'>;
  const page = (store2: PendingStore = pending) =>
    browserPairAsker({ fetchFn: fetchFn as typeof fetch, subtle, store, pending: store2, origin: ORIGIN, locks, now: () => state.now });
  return { state, store, pending, page };
}

describe('the comparison number in the page', () => {
  it('is the one of the golden file, like the hub and the phone apps', async () => {
    for (const c of golden.cases) {
      const offer = { name: c.name, key: c.key, confirmKey: c.confirm_key, rPhone: c.r_phone };
      expect(await commitment(subtle, offer), c.name).toBe(c.commit);
      expect(await comparisonNumber(subtle, c.origin, c.hub, offer, c.r_hub), c.name).toBe(c.number);
    }
    expect(golden.origins.length).toBeGreaterThan(3);
    for (const { written, canonical } of golden.origins) {
      expect(canonicalOrigin(written), written).toBe(canonical);
    }
  });
});

describe('pairing without a code in the page', () => {
  it('shows the number of both sides, keeps the keys apart, and takes them only on yes', async () => {
    const p = phone();
    const earlier = { id: 'ee'.repeat(16) } as DeviceRecord;
    p.store.value = earlier;
    const asked = await p.page().ask(' Fairphone ');
    expect(asked).toEqual({ state: 'waiting', name: 'Fairphone', number: p.state.number });
    expect(p.pending.value?.keys.privateKey.extractable).toBe(false);

    p.state.status = 'approved';
    expect(await p.page().check()).toEqual({ state: 'confirm', name: 'Fairphone', number: p.state.number });
    expect(await p.page().kept()).toMatchObject({ state: 'confirm' });
    expect(p.store.value).toBe(earlier);

    const keys = p.pending.value?.keys;
    await p.page().confirm(true, p.state.number);
    expect(p.store.value).toMatchObject({ id: DEVICE, keys });
    expect(p.pending.value).toBeNull();
  });

  it('leaves the earlier pairing alone on no', async () => {
    const p = phone();
    const earlier = { id: 'ee'.repeat(16) } as DeviceRecord;
    p.store.value = earlier;
    await p.page().ask('Fairphone');
    p.state.status = 'approved';
    await p.page().check();
    await p.page().confirm(false, p.state.number);
    expect(p.store.value).toBe(earlier);
    expect(p.pending.value).toBeNull();
  });

  it('changes nothing with the answer to a request given up or begun anew meanwhile', async () => {
    for (const status of ['approved', 'denied']) {
      const p = phone();
      const page = p.page();
      await page.ask('First');
      p.state.status = status;
      p.state.meanwhile = () => page.cancel();
      expect(await page.check(), status).toEqual({ state: 'none' });
      expect(p.pending.value, status).toBeNull();

      await page.ask('First');
      p.state.meanwhile = async () => void (await page.ask('Second'));
      expect(await page.check(), status).toMatchObject({ state: 'waiting', name: 'Second' });
      expect(p.pending.value?.name, status).toBe('Second');
      expect(p.pending.value?.device, status).toBeUndefined();
    }
  });

  it('keeps no request that was cancelled while it was being asked', async () => {
    const p = phone();
    const page = p.page();
    p.state.atReveal = () => p.page().cancel();
    expect(await page.ask('First')).toEqual({ state: 'none' });
    expect(p.pending.value).toBeNull();

    p.state.atReveal = async () => void (await p.page().ask('Second'));
    expect(await page.ask('First')).toMatchObject({ state: 'waiting', name: 'Second' });
    expect(p.pending.value?.name).toBe('Second');
  });

  it('does not bring back what another tab gave up between reading and writing', async () => {
    const p = phone();
    await p.page().ask('First');
    p.state.status = 'approved';
    let reads = 0;
    let other: Promise<void> | undefined;
    // The other tab cancels right after this one read the record for the second time, before it writes.
    const slow: PendingStore = {
      ...p.pending,
      load: async () => {
        const value = p.pending.value;
        if (++reads === 2) {
          other = p.page().cancel();
          await new Promise((done) => setTimeout(done, 5));
        }
        return value;
      },
      save: p.pending.save,
      clear: p.pending.clear,
    };
    await p.page(slow).check();
    await other;
    expect(p.pending.value).toBeNull();
  });

  it('asks the hub nothing when the browser can keep nothing', async () => {
    const p = phone();
    await expect(p.page(indexedDbPendingStore(undefined)).ask('Fairphone')).rejects.toMatchObject({ code: 'no_storage' });
    expect(p.state.paths).toEqual([]);
  });

  it('takes no answer about another number', async () => {
    const p = phone();
    await p.page().ask('Fairphone');
    p.state.status = 'approved';
    await p.page().check();
    for (const yes of [true, false]) expect(await p.page().confirm(yes, 'not shown')).toBe(false);
    expect(p.store.value).toBeNull();
    expect(p.pending.value?.device).toBe(DEVICE);
  });

  it('is void once a code paired the page meanwhile', async () => {
    const p = phone();
    await p.page().ask('Fairphone');
    p.state.status = 'approved';
    await p.page().check();
    const coded = { id: 'ef'.repeat(16) } as DeviceRecord;
    p.store.value = coded;
    expect(await p.page().confirm(true, p.state.number)).toBe(false);
    expect(p.store.value).toBe(coded);
    expect(p.pending.value).toBeNull();
  });

  it('forgets a question left over a device record that is kept already', async () => {
    const p = phone();
    await p.page().ask('Fairphone');
    p.state.status = 'approved';
    await p.page().check();
    const left = p.pending.value!;
    await p.page().confirm(true, p.state.number);
    p.pending.value = left;
    expect(await p.page().kept()).toEqual({ state: 'none' });
    expect(p.pending.value).toBeNull();
  });

  it('keeps nothing of a request that was denied or ran out', async () => {
    const p = phone();
    await p.page().ask('Fairphone');
    p.state.status = 'denied';
    expect(await p.page().check()).toEqual({ state: 'denied' });
    expect(p.pending.value).toBeNull();

    await p.page().ask('Fairphone');
    p.state.now += 600_000;
    p.state.paths.length = 0;
    expect(await p.page().check()).toEqual({ state: 'gone' });
    expect(p.state.paths).toEqual([]);
    expect(p.pending.value).toBeNull();
  });
});
