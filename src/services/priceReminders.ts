import type { Place } from '../types/admin';
import type { RouteToll } from '../types/tolls';
import { distanceBetweenKm } from './gpsTracking';
import { isFreshGpsFix } from './gpsFreshness';
import type { DeviceLocation } from './locationService';

export const PRICE_REMINDER_KINDS = ['fuel', 'hotel', 'inn', 'toll'] as const;
export const PRICE_STOP_MS = 60_000;
/** Fuel asks only after a few minutes stopped at the station, not on a quick pass. */
export const FUEL_STOP_MS = 180_000;
export const FUEL_RADIUS_KM = 0.15;
export const PRICE_REMINDER_COOLDOWN_MS = 24 * 60 * 60_000;
export const PRICE_REMINDERS_PREFERENCE_KEY = 'role:price-reminders:v1';
export const PRICE_REMINDERS_SHOWN_KEY = 'role:price-reminders-shown:v1';
export const PRICE_REMINDERS_EVENT = 'role:price-reminders-change';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const defaultStorage = (): StorageLike | null => {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
};

/** On by default; the driver can turn price reminders off in settings. */
export function readPriceRemindersPreference(storage: StorageLike | null = defaultStorage()): boolean {
  try { return storage?.getItem(PRICE_REMINDERS_PREFERENCE_KEY) !== 'false'; } catch { return true; }
}
export function writePriceRemindersPreference(enabled: boolean, storage: StorageLike | null = defaultStorage()): void {
  try { storage?.setItem(PRICE_REMINDERS_PREFERENCE_KEY, String(enabled)); } catch { /* session-only */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PRICE_REMINDERS_EVENT));
}

/** Persistent per-place cooldown: at most one reminder per place per day, across app restarts. */
export function priceReminderOnCooldown(id: string, now = Date.now(), storage: StorageLike | null = defaultStorage()): boolean {
  try {
    const shown = JSON.parse(storage?.getItem(PRICE_REMINDERS_SHOWN_KEY) ?? '{}') as Record<string, number>;
    return (shown[id] ?? 0) > now - PRICE_REMINDER_COOLDOWN_MS;
  } catch { return false; }
}
export function markPriceReminderShown(id: string, now = Date.now(), storage: StorageLike | null = defaultStorage()): void {
  try {
    const shown = JSON.parse(storage?.getItem(PRICE_REMINDERS_SHOWN_KEY) ?? '{}') as Record<string, number>;
    for (const key of Object.keys(shown)) if (shown[key] <= now - PRICE_REMINDER_COOLDOWN_MS) delete shown[key];
    shown[id] = now;
    storage?.setItem(PRICE_REMINDERS_SHOWN_KEY, JSON.stringify(shown));
  } catch { /* cooldown just will not persist */ }
}

export function priceReminderNotification(reminder: PriceReminder): { title: string; body: string } {
  if (reminder.kind === 'fuel') return {
    title: 'Parado no posto? ⛽',
    body: `Ajuda a gente com o preço do combustível em ${reminder.name}. Toque para informar.`
  };
  if (reminder.kind === 'lodging') return { title: 'Parado por aqui?', body: `Informe o valor da diária em ${reminder.name}.` };
  return { title: 'Passou pelo pedágio?', body: `Informe a tarifa em ${reminder.name}.` };
}
const MAX_FIX_GAP_MS = 15_000;
const MAX_PARKED_SPEED = 1.4;
const TOLL_APPROACH_KM = 0.45;
const TOLL_EXIT_KM = 0.12;
/** Notify only ~200 m after the toll, once clear of the booths. */
export const TOLL_NOTIFY_AFTER_KM = 0.2;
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
      } else if (distance < stopDistance && distance <= (candidate.kind === 'fuel' ? FUEL_RADIUS_KM : 0.09)) {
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
        if (tollDistance >= TOLL_NOTIFY_AFTER_KM && approach.seenNear &&
          distanceBetweenKm(approach.before, fix.coords) >= 0.88 * (distanceBetweenKm(approach.before, toll.coords) + tollDistance)) passed = toll;
      }
      // Rearm only after notifying (or leaving the approach radius), so the
      // 200 m point is not missed and an immediate return does not retrigger;
      // the persistent per-place cooldown covers the rest of the day.
      if (passed || tollDistance > TOLL_APPROACH_KM) approach = { id: toll.id, before: fix.coords, seenNear: false };
    }

    if ((fix.speedMetersPerSecond ?? 0) > MAX_PARKED_SPEED) stop = null;
    else if (!stop || distanceBetweenKm(stop.anchor.coords, fix.coords) > 0.02) {
      stop = { anchor: fix, placeId: nearby?.id, since: fix.timestamp };
    } else if (stop.placeId !== nearby?.id) {
      stop = { ...stop, placeId: nearby?.id, since: fix.timestamp };
    }
    // At a standstill the OS can omit speed. Use a continuous cluster of fixes.
    const parked = !!stop && fix.timestamp - stop.anchor.timestamp >= (fix.speedMetersPerSecond == null ? 8_000 : 3_000);
    const visited = nearby && stop && fix.timestamp - stop.since >= (nearby.kind === 'fuel' ? FUEL_STOP_MS : PRICE_STOP_MS) ? nearby : undefined;
    return { parked, visited, passed };
  };
  return { observe };
}

/** A toll passed while the banner could not be shown yet. `marked`: the daily
 * cooldown was already spent on it because a notification reached the driver. */
export type QueuedPriceReminder = { place: PriceReminder; until: number; marked: boolean };
export type PriceReminderPlan = {
  /** New queue value; undefined keeps the current one. */
  queue?: QueuedPriceReminder | null;
  /** Show this in-app banner; null hides the current one; undefined keeps it. */
  banner?: PriceReminder | null;
  /** Place whose daily cooldown starts now. */
  mark?: string;
};
const QUEUE_MS = 30 * 60_000;

/** What to do with one tracker update. In the background only a system
 * notification reaches the driver: if none can be shown, nothing is spent and
 * the reminder waits for the app to be visible again (in the Android app the
 * browser Notification API does not exist, so this used to burn the cooldown). */
export function planPriceReminder({ update, hidden, busy, bannerKind, queued, now, onCooldown, notify }: {
  update: { parked: boolean; visited?: PriceReminder; passed?: PriceReminder };
  hidden: boolean;
  /** A banner or a price form is already open. */
  busy: boolean;
  bannerKind?: PriceReminder['kind'];
  queued: QueuedPriceReminder | null;
  now: number;
  onCooldown: (id: string) => boolean;
  notify: (reminder: PriceReminder) => boolean;
}): PriceReminderPlan {
  if (update.passed) {
    const toll = update.passed;
    if (onCooldown(toll.id)) return {};
    if (hidden) return notify(toll)
      ? { mark: toll.id, queue: { place: toll, until: now + QUEUE_MS, marked: true } }
      : { queue: { place: toll, until: now + QUEUE_MS, marked: false } };
    if (busy) return { queue: { place: toll, until: now + QUEUE_MS, marked: false } };
    return { mark: toll.id, banner: toll };
  }
  // A toll banner stays up while driving away (it auto-dismisses); other
  // reminders only make sense while stopped.
  if (!update.parked) return bannerKind && bannerKind !== 'toll' ? { banner: null } : {};
  const pending = queued && queued.until >= now ? queued : null;
  const next = pending ? pending.place : update.visited;
  if (busy || !next) return {};
  if (pending?.marked) return hidden ? {} : { queue: null, banner: next };
  if (onCooldown(next.id)) return pending ? { queue: null } : {};
  if (hidden) return notify(next) ? { mark: next.id, ...(pending ? { queue: null } : {}) } : {};
  return { mark: next.id, banner: next, ...(pending ? { queue: null } : {}) };
}
