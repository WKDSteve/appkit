// Pairing without a code, the PC's side (docs/MOBILE.md of appkit): the requests that wait at the hub and the decision
// about them. The page of the PC only: the hub refuses these routes to a device. The list has no comparison number; the
// person brings it from the phone.
import { ApiError, type HubClient } from './client';

/** A request as the list shows it. */
export interface PairRequest {
  readonly request: string;
  /** The name the person gave the phone. */
  readonly name: string;
  /** The address it came from, when the way there names one. */
  readonly sender: string | null;
  /** Time left for the decision. */
  readonly seconds: number;
}

export interface PairRequestList {
  readonly requests: readonly PairRequest[];
  /** New requests are refused for so long, after too many denials; null: they are taken. */
  readonly pausedSeconds: number | null;
}

export type PairDecision =
  | { readonly status: 'approved'; readonly number: string }
  | { readonly status: 'wrong'; readonly left: number }
  | { readonly status: 'closed' };

const ROUTE = '/api/devices';

function bad(): ApiError {
  return new ApiError(502, 'bad_reply', 'not the answer of a hub');
}

function requestOf(value: unknown): PairRequest {
  const r = value as { request?: unknown; name?: unknown; sender?: unknown; seconds?: unknown };
  if (typeof r.request !== 'string' || typeof r.name !== 'string' || typeof r.seconds !== 'number') throw bad();
  return { request: r.request, name: r.name, sender: typeof r.sender === 'string' ? r.sender : null, seconds: r.seconds };
}

export async function listPairRequests(client: HubClient<unknown>): Promise<PairRequestList> {
  const doc = await client.json<{ requests?: unknown; paused_seconds?: unknown }>(`${ROUTE}/requests`);
  if (!Array.isArray(doc.requests)) throw bad();
  return {
    requests: doc.requests.map(requestOf),
    pausedSeconds: typeof doc.paused_seconds === 'number' ? doc.paused_seconds : null,
  };
}

/** Approve with the six digits the phone shows, as a string: a leading zero counts. */
export async function approvePairRequest(client: HubClient<unknown>, request: string, number: string): Promise<PairDecision> {
  const doc = await client.postJson<{ status?: unknown; number?: unknown; left?: unknown }>(`${ROUTE}/requests/approve`, {
    request,
    number,
  });
  if (doc.status === 'approved' && typeof doc.number === 'string') return { status: 'approved', number: doc.number };
  if (doc.status === 'wrong' && typeof doc.left === 'number') return { status: 'wrong', left: doc.left };
  if (doc.status === 'closed') return { status: 'closed' };
  throw bad();
}

export function denyPairRequest(client: HubClient<unknown>, request: string): Promise<void> {
  return client.post(`${ROUTE}/requests/deny`, { request });
}

/** Take new requests again after too many denials. */
export function resumePairRequests(client: HubClient<unknown>): Promise<void> {
  return client.post(`${ROUTE}/requests/resume`, {});
}
