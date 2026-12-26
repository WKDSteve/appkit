// The paired devices as the page of the PC lists and removes them (docs/MOBILE.md of appkit). The hub refuses both
// routes to a device; the list holds no key.
import { ApiError, type HubClient } from './client';

export interface Device {
  readonly id: string;
  readonly name: string;
  /** `read`, `create`, `change` or `trigger`; a command changes it. */
  readonly level: string;
  /** Seconds since 1970. */
  readonly paired: number;
  /** Seconds since 1970; null: it has not logged in since it paired. */
  readonly lastUsed: number | null;
}

function deviceOf(value: unknown): Device {
  const d = value as { id?: unknown; name?: unknown; level?: unknown; paired?: unknown; last_used?: unknown };
  if (typeof d.id !== 'string' || typeof d.name !== 'string' || typeof d.level !== 'string' || typeof d.paired !== 'number') {
    throw new ApiError(502, 'bad_reply', 'not the answer of a hub');
  }
  return { id: d.id, name: d.name, level: d.level, paired: d.paired, lastUsed: typeof d.last_used === 'number' ? d.last_used : null };
}

export async function listDevices(client: HubClient<unknown>): Promise<readonly Device[]> {
  const doc = await client.json<{ devices?: unknown }>('/api/devices');
  if (!Array.isArray(doc.devices)) throw new ApiError(502, 'bad_reply', 'not the answer of a hub');
  return doc.devices.map(deviceOf);
}

/** The device is forgotten and its sessions end at once. */
export function removeDevice(client: HubClient<unknown>, device: string): Promise<void> {
  return client.post('/api/devices/revoke', { device });
}
