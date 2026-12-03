import { useEffect, useMemo, useState } from 'react';
import { fuelApi } from '../services/fuelApi';
import {
  ROAD_CLOSURE_REFRESH_MS, roadClosureState, roadClosureViewport, type RoadClosure
} from '../services/roadClosures';
import type { RoadAlertViewport } from './useViewportRoadAlerts';

const EMPTY: RoadClosure[] = [];

export function useViewportRoadClosures(viewport: RoadAlertViewport | null): RoadClosure[] {
  const bounds = roadClosureViewport(viewport);
  const query = bounds ? new URLSearchParams({
    south: String(bounds.south), north: String(bounds.north), west: String(bounds.west), east: String(bounds.east)
  }).toString() : '';
  const [snapshot, setSnapshot] = useState<{ closures: RoadClosure[]; signature: string; freshUntil: number }>();
  const [time, setTime] = useState(Date.now);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden || !navigator.onLine) return;
      try {
        pending = true;
        const result = await fuelApi<{ available: boolean; closures: RoadClosure[] }>(`/traffic/closures?${query}`, { signal: controller.signal });
        if (!controller.signal.aborted && result.available) {
          const now = Date.now();
          setTime(now);
          const closures = Array.isArray(result.closures) ? result.closures : EMPTY;
          const signature = JSON.stringify(closures);
          // Keep open detail balloons when a refresh returns identical geometry.
          setSnapshot(previous => ({ signature, closures: previous?.signature === signature ? previous.closures : closures,
            freshUntil: now + 2 * ROAD_CLOSURE_REFRESH_MS }));
        }
      } catch {
        // A short network interruption keeps recent information visible.
      } finally {
        pending = false;
      }
    };
    const timer = window.setTimeout(() => void refresh(), 350);
    const interval = window.setInterval(() => void refresh(), ROAD_CLOSURE_REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [query]);

  useEffect(() => {
    if (!snapshot || time >= snapshot.freshUntil || !snapshot.closures.length) return;
    let boundary = snapshot.freshUntil;
    for (const closure of snapshot.closures) {
      for (const date of [closure.startsAt, closure.endsAt]) {
        const at = date ? Date.parse(date) : 0;
        if (at > time) boundary = Math.min(boundary, at);
      }
    }
    const timer = window.setTimeout(() => setTime(Date.now()), Math.max(0, boundary - Date.now()));
    return () => window.clearTimeout(timer);
  }, [snapshot, time]);

  const closures = query && snapshot && time < snapshot.freshUntil ? snapshot.closures : EMPTY;
  const states = closures.map(closure => roadClosureState(closure, time)).join(',');
  return useMemo(() => {
    const status = states.split(',');
    return closures.length ? closures.filter((_, index) => status[index] !== 'expired') : EMPTY;
  }, [closures, states]);
}
