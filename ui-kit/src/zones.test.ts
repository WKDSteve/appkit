// The time zones of meetings: a wall time of a zone in the machine's time and back, across the changes of summer time.
// The machine's zone is given (`local`), so the tests do not depend on where they run. The United States change on
// 2026-03-08 and 2026-11-01, Europe on 2026-03-29 and 2026-10-25: between those days New York and Vienna are five hours
// apart, else six. The cases are those of tasks-desktop and tasks-mobile, which had one copy each before.

import { describe, expect, it, vi } from 'vitest';
import { instantOf, knownZone, localWall, wallMinutes, wallTime, zoneName, zoneWall } from './zones';

const NY = 'America/New_York';
const VIE = 'Europe/Vienna';

describe('a wall time of a zone in the time of another', () => {
  it('follows both changes of summer time: the US and the EU change on other days', () => {
    expect(localWall('2026-03-02T08:00', NY, VIE)).toBe('2026-03-02T14:00'); // winter both: six hours
    expect(localWall('2026-03-16T08:00', NY, VIE)).toBe('2026-03-16T13:00'); // New York changed, Vienna not yet: five
    expect(localWall('2026-04-06T08:00', NY, VIE)).toBe('2026-04-06T14:00'); // summer both: six
    expect(localWall('2026-10-26T08:00', NY, VIE)).toBe('2026-10-26T13:00'); // Vienna back already, New York not: five
    expect(localWall('2026-11-02T08:00', NY, VIE)).toBe('2026-11-02T14:00'); // winter both again
  });
  it('reads a skipped time later and a repeated one as the earlier, as Temporal does with compatible', () => {
    // 02:30 does not exist in New York on 2026-03-08: read as 03:30 summer time (07:30 UTC)
    expect(new Date(instantOf('2026-03-08T02:30', NY)).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    // 01:30 comes twice in New York on 2026-11-01: the first one, still summer time (05:30 UTC)
    expect(new Date(instantOf('2026-11-01T01:30', NY)).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    // Vienna skips 02:00-03:00 on 2026-03-29 and repeats it on 2026-10-25
    expect(new Date(instantOf('2026-03-29T02:30', VIE)).toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(new Date(instantOf('2026-10-25T02:30', VIE)).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(instantOf('no time', VIE)).toBeNaN();
  });
  it('changes the day when the zones are a day apart', () => {
    expect(localWall('2026-03-16T22:00', NY, VIE)).toBe('2026-03-17T03:00');
    expect(localWall('2026-03-16T01:00', VIE, NY)).toBe('2026-03-15T20:00');
  });
  it('goes back into the zone of the meeting', () => {
    expect(zoneWall('2026-03-16T13:00', NY, VIE)).toBe('2026-03-16T08:00');
    expect(zoneWall('2026-03-02T14:00', NY, VIE)).toBe('2026-03-02T08:00');
    // a round trip keeps the time on every day around the changes
    for (const day of ['2026-03-07', '2026-03-08', '2026-03-09', '2026-03-28', '2026-03-29', '2026-10-25', '2026-11-01']) {
      const at = `${day}T10:00`;
      expect(zoneWall(localWall(at, NY, VIE), NY, VIE)).toBe(at);
    }
  });
  it('leaves a time alone without a zone or with one it does not know', () => {
    expect(localWall('2026-03-16T08:00', undefined, VIE)).toBe('2026-03-16T08:00');
    expect(localWall('2026-03-16T08:00', null, VIE)).toBe('2026-03-16T08:00');
    expect(localWall('2026-03-16T08:00', 'Mars/Base', VIE)).toBe('2026-03-16T08:00');
    expect(zoneWall('2026-03-16T08:00', 'Mars/Base', VIE)).toBe('2026-03-16T08:00');
    expect(localWall('2026-03-16', NY, VIE)).toBe('2026-03-16'); // a day alone has no time to move
    expect(knownZone(NY)).toBe(true);
    expect(knownZone('Mars/Base')).toBe(false);
    expect(knownZone(undefined)).toBe(false);
    expect(knownZone(null)).toBe(false);
  });
  it('names the place of a zone', () => {
    expect(zoneName(NY)).toBe('New York');
    expect(zoneName('UTC')).toBe('UTC');
    expect(zoneName('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
  });
});

describe('wall times without a zone', () => {
  it('counts minutes of a wall time, a day alone as its midnight, anything else as NaN', () => {
    expect(wallMinutes('1970-01-01T00:01')).toBe(1);
    expect(wallMinutes('1970-01-02')).toBe(24 * 60);
    expect(wallMinutes('1970-01-01T00:00:00')).toBeNaN();
    expect(wallMinutes('tomorrow')).toBeNaN();
  });
  it('writes an instant as the wall time of a zone', () => {
    expect(wallTime(Date.UTC(2026, 2, 16, 13, 0), NY)).toBe('2026-03-16T09:00');
    expect(wallTime(Date.UTC(2026, 2, 16, 13, 0), 'UTC')).toBe('2026-03-16T13:00');
  });
});

describe('the cost of the reckoning', () => {
  it('makes one formatter per zone, not one per call', () => {
    const made = vi.spyOn(Intl, 'DateTimeFormat');
    try {
      for (let i = 0; i < 200; i += 1) localWall('2026-03-16T08:00', 'Asia/Kathmandu', 'Pacific/Auckland');
      expect(made.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      made.mockRestore();
    }
  });
});
