import type { Place } from '../types/admin';
import type { RouteToll } from '../types/tolls';
import { distanceBetweenKm } from './gpsTracking';
import { isFreshGpsFix } from './gpsFreshness';
import type { DeviceLocation } from './locationService';

export const PRICE_REMINDER_KINDS = ['fuel', 'hotel', 'inn', 'toll'] as const;
export const PRICE_STOP_MS = 60_000;
const MAX_FIX_GAP_MS = 15_000;
const MAX_PARKED_SPEED = 1.4;
const TOLL_APPROACH_KM = 0.45;
const TOLL_EXIT_KM = 0.12;
const TOLL_NEAR_KM = 0.07;
type Coordinates = DeviceLocation['coords'];
type PricePlace = { id: string; name: string; coords: Coordinates };
export type PriceReminder = PricePlace & (
  { kind: 'fuel' } | { kind: 'lodging'; place: Place } | { kind: 'toll'; toll: RouteToll }
);
type TollApproach = { id: string; before: Coordinates; seenNear: boolean };
type Stop = { anchor: DeviceLocation; placeId: string | undefined; since: number };

export function priceReminderCandidates(places: Place[], tolls: RouteToll[]): PriceReminder[] {
  const candidates: PriceReminder[] = tolls.map(toll => ({ ...toll, kind: 'toll', toll }));
  const routeIds = new Set(tolls.map(toll => toll.id));
  for (const place of places) {
    if (place.active === false || routeIds.has(place.id)) continue;
    const coords: Coordinates = [place.lat, place.lng];
    const target = { id: place.id, name: place.name, coords };
    if (place.kind === 'fuel') candidates.push({ ...target, kind: 'fuel' });
    else if (place.kind === 'hotel' || place.kind === 'inn') candidates.push({ ...target, kind: 'lodging', place });
    else if (place.kind === 'toll') {
      candidates.push({ ...target, kind: 'toll', toll: { ...target, sourceUrl: place.sourceUrl, passages: 1, price: null } });
    }
  }
  return candidates;
}

export function createPriceReminderTracker() {
  let last: DeviceLocation | null = null;
  let stop: Stop | null = null;
  let approach: TollApproach | null = null;

  const observe = (fix: DeviceLocation | null, candidates: PriceReminder[], now = Date.now()) => {
    if (!fix || !isFreshGpsFix(fix.timestamp, now) || !(fix.accuracyMeters >= 0 && fix.accuracyMeters <= 35)) {
      last = stop = approach = null;
      return { parked: false };
    }
    if (last && fix.timestamp <= last.timestamp) return;
    const previous = last;
    const gap = previous ? fix.timestamp - previous.timestamp : Infinity;
    const step = previous ? distanceBetweenKm(previous.coords, fix.coords) : 0;
    const continuous = gap <= MAX_FIX_GAP_MS && step <= 0.03 + gap * 0.00006;
    last = fix;
    if (!continuous) { stop = null; approach = null; }

    let nearby: PriceReminder | undefined, toll: PriceReminder | undefined;
    let stopDistance = Infinity, tollDistance = Infinity;
    for (const candidate of candidates) {
      const distance = distanceBetweenKm(fix.coords, candidate.coords);
      if (candidate.kind === 'toll') {
        if (distance <= TOLL_APPROACH_KM && distance < tollDistance) { toll = candidate; tollDistance = distance; }
      } else if (distance < stopDistance && distance <= (candidate.kind === 'fuel' ? 0.075 : 0.09)) {
        nearby = candidate; stopDistance = distance;
      }
    }

    let passed: PriceReminder | undefined;
    if (!toll) approach = null;
    else {
      const previousDistance = previous && continuous ? distanceBetweenKm(previous.coords, toll.coords) : Infinity;
      if (approach?.id !== toll.id) {
        approach = previous && previousDistance >= TOLL_EXIT_KM && previousDistance <= TOLL_APPROACH_KM
          ? { id: toll.id, before: previous.coords, seenNear: false } : null;
      }
      if (approach) {
        // A fast gantry crossing can fall between two consecutive GPS fixes.
        if (tollDistance <= TOLL_NEAR_KM || previousDistance + tollDistance - step <= 0.025) approach.seenNear = true;
        if (tollDistance >= TOLL_EXIT_KM && approach.seenNear &&
          distanceBetweenKm(approach.before, fix.coords) >= 0.88 * (distanceBetweenKm(approach.before, toll.coords) + tollDistance)) passed = toll;
      }
      if (tollDistance >= TOLL_EXIT_KM) approach = { id: toll.id, before: fix.coords, seenNear: false };
    }

    if ((fix.speedMetersPerSecond ?? 0) > MAX_PARKED_SPEED) stop = null;
    else if (!stop || distanceBetweenKm(stop.anchor.coords, fix.coords) > 0.02) {
      stop = { anchor: fix, placeId: nearby?.id, since: fix.timestamp };
    } else if (stop.placeId !== nearby?.id) {
      stop = { ...stop, placeId: nearby?.id, since: fix.timestamp };
    }
    // At a standstill the OS can omit speed. Use a continuous cluster of fixes.
    const parked = !!stop && fix.timestamp - stop.anchor.timestamp >= (fix.speedMetersPerSecond == null ? 8_000 : 3_000);
    const visited = nearby && stop && fix.timestamp - stop.since >= PRICE_STOP_MS ? nearby : undefined;
    return { parked, visited, passed };
  };
  return { observe };
}
