import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useNearbyPlaces } from '../hooks/useNearbyPlaces';
import { useMapAppearance } from '../hooks/useMapAppearance';
import { isFreshGpsFix } from '../services/gpsFreshness';
import { createPriceReminderTracker, markPriceReminderShown, priceReminderCandidates, priceReminderNotification, priceReminderOnCooldown, PRICE_REMINDER_KINDS, PRICE_REMINDERS_EVENT, readPriceRemindersPreference, type PriceReminder } from '../services/priceReminders';
import type { DeviceLocation } from '../services/locationService';
import type { RouteToll } from '../types/tolls';
import { FuelStationModal } from './FuelStationModal';
import { PlaceModal } from './PlaceModal';
import { TollModal } from './TollModal';

const NO_TOLLS: RouteToll[] = [];
const descriptions = {
  fuel: 'Informe o preço do combustível',
  lodging: 'Informe o valor da diária',
  toll: 'Informe a tarifa do pedágio'
};

export function PriceReminders({ position, tolls = NO_TOLLS, vehicleType = 'car', navigating }: {
  position: DeviceLocation | null;
  tolls?: RouteToll[];
  vehicleType?: 'car' | 'motorcycle';
  navigating?: boolean;
}) {
  const { theme } = useMapAppearance();
  const [tracker] = useState(createPriceReminderTracker);
  const [notice, setNotice] = useState<PriceReminder | null>(null);
  const [editor, setEditor] = useState<PriceReminder | null>(null);
  const [enabled, setEnabled] = useState(readPriceRemindersPreference);
  useEffect(() => {
    const sync = () => setEnabled(readPriceRemindersPreference());
    window.addEventListener(PRICE_REMINDERS_EVENT, sync);
    return () => window.removeEventListener(PRICE_REMINDERS_EVENT, sync);
  }, []);
  const passed = useRef<{ place: PriceReminder; until: number } | null>(null);
  const live = position && isFreshGpsFix(position.timestamp) && position.accuracyMeters <= 35 ? position : null;
  // Lookup only a coarse cell, independently of the camera or map style.
  const anchor: [number, number] | null = live ? [Number(live.coords[0].toFixed(2)), Number(live.coords[1].toFixed(2))] : null;
  const places = useNearbyPlaces(anchor ? [anchor] : [], !!anchor, 2,
    { kinds: PRICE_REMINDER_KINDS, keepNearbyWhileLoading: true });
  const candidates = useMemo(() => priceReminderCandidates(places, tolls), [places, tolls]);

  useEffect(() => {
    const now = Date.now();
    const update = tracker.observe(enabled ? live : null, candidates, now);
    if (!update) return;
    // System notification when permission was already granted (e.g. app in
    // background during navigation); the in-app banner is the fallback.
    // Never prompt for permission from here. Returns true if it notified.
    const notify = (next: PriceReminder) => {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
      try {
        const { title, body } = priceReminderNotification(next);
        const notification = new Notification(title, { body, tag: `price-reminder-${next.id}` });
        notification.onclick = () => { window.focus(); setEditor(next); setNotice(null); notification.close(); };
        return true;
      } catch { return false; }
    };
    const show = (next: PriceReminder, banner: boolean) => {
      if (priceReminderOnCooldown(next.id, now)) return;
      markPriceReminderShown(next.id, now);
      const notified = notify(next);
      if (banner || !notified) setNotice(next);
    };
    if (update.passed && (notice || editor)) {
      passed.current = { place: update.passed, until: now + 30 * 60_000 };
      return;
    }
    if (update.passed) {
      // Toll: ask ~200 m after the booths, while the price is fresh. With a
      // system notification the banner waits until the driver stops; without
      // permission the banner is the only way to ask, so show it now.
      const queued = update.passed;
      if (priceReminderOnCooldown(queued.id, now)) return;
      markPriceReminderShown(queued.id, now);
      if (notify(queued)) passed.current = { place: queued, until: now + 30 * 60_000 };
      else setNotice(queued);
      return;
    }
    // A toll banner stays up while driving away (it auto-dismisses); other
    // reminders only make sense while stopped.
    if (!update.parked) { if (notice?.kind !== 'toll') setNotice(null); return; }
    const next = passed.current && passed.current.until >= now ? passed.current.place : update.visited;
    if (notice || editor || !next) return;
    const wasQueued = next === passed.current?.place;
    passed.current = null;
    // Queued toll reminders were already marked/notified when they passed.
    if (wasQueued) { setNotice(next); return; }
    show(next, true);
  }, [live, candidates, notice, editor, tracker, enabled]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 45_000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const pause = () => {
      // Keep tracking while hidden so the system notification can fire during
      // navigation; only the banner is dismissed.
      if (document.hidden) setNotice(null);
    };
    document.addEventListener('visibilitychange', pause);
    return () => document.removeEventListener('visibilitychange', pause);
  }, [tracker]);

  const close = () => setEditor(null);
  return <>
    {notice && live && createPortal(
      <aside aria-label="Lembrete de preço" style={{ top: navigating ? 'calc(env(safe-area-inset-top, 0px) + 136px)' : 'calc(env(safe-area-inset-top, 0px) + 172px)' }}
        className={`fixed inset-x-3 z-[55] mx-auto flex max-w-sm items-center gap-1 rounded-2xl border p-2 shadow-lg ${theme === 'dark' ? 'border-slate-600 bg-slate-800 text-slate-50' : 'border-blue-100 bg-white text-slate-900'}`}>
        <button type="button" onClick={() => { setEditor(notice); setNotice(null); }}
          className="min-h-11 min-w-0 flex-1 rounded-xl px-2 text-left text-sm">
          <strong className="block">{descriptions[notice.kind]}</strong>
          <span className="block truncate text-xs opacity-75">{notice.name}</span>
        </button>
        <button type="button" className="grid size-11 shrink-0 place-items-center rounded-xl" aria-label="Dispensar lembrete de preço"
          onClick={() => setNotice(null)}><X size={19} aria-hidden="true" /></button>
      </aside>, document.body)}
    {editor?.kind === 'fuel' && <FuelStationModal stationId={editor.id} initialMode="edit" onClose={close} />}
    {editor?.kind === 'lodging' && <PlaceModal place={editor.place} editNightlyRate onClose={close} />}
    {editor?.kind === 'toll' && <TollModal toll={editor.toll} vehicleType={vehicleType} onClose={close} />}
  </>;
}
