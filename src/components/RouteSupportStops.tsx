import { useEffect, useMemo, useState } from 'react';
import { BedDouble, Fuel, Landmark, Phone, ShieldCheck, Utensils } from 'lucide-react';
import type { MandatoryStop } from '../types/itinerary';
import { sampleRoutePath } from '../types/itinerary';
import { FuelApiError, fuelApi } from '../services/fuelApi';
import {
  ROUTE_SUPPORT_GROUPS, ROUTE_SUPPORT_KIND_LABELS, formatRouteSupportDistance,
  type RouteSupportGroup, type RouteSupportItem, type RouteSupportResult
} from '../services/routeSupport';

const ICONS: Record<RouteSupportGroup, typeof Fuel> = { fuel: Fuel, food: Utensils, sleep: BedDouble, visit: Landmark, safety: ShieldCheck };
const PAGE = 8;
/** Each call imports up to two ~40 km stretches; the API accepts trips of up to
 * 3000 km, so the longest trip needs ~38 rounds (plus the destination). */
const MAX_DISCOVERY_ROUNDS = 40;
/** The API limits discovery calls per minute; wait and go on instead of giving up mid-trip. */
const RATE_LIMIT_WAIT_MS = 30_000;
const wait = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const timer = window.setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { window.clearTimeout(timer); resolve(); }, { once: true });
});

/** "Pelo caminho": where to fuel, eat, sleep, visit and find the police along the trip. */
export function RouteSupportStops({ routePath, stops, busy, onToggle, onShowOnMap, onFocus }: {
  routePath: [number, number][]; stops: MandatoryStop[]; busy: boolean;
  onToggle: (item: RouteSupportItem) => void;
  /** Places of the selected group, to pin on the trip map. */
  onShowOnMap?: (items: RouteSupportItem[]) => void;
  /** Moves the trip map to one place. */
  onFocus?: (item: RouteSupportItem) => void;
}) {
  const sampled = useMemo(() => sampleRoutePath(routePath, 1500), [routePath]);
  const key = useMemo(() => JSON.stringify(sampleRoutePath(routePath, 40)), [routePath]);
  const [result, setResult] = useState<RouteSupportResult | null>(null);
  const [status, setStatus] = useState<'loading' | 'searching' | 'ready' | 'error'>('loading');
  const [group, setGroup] = useState<RouteSupportGroup>('fuel');
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    if (sampled.length < 2) return;
    const controller = new AbortController();
    const request = (discover: boolean) => fuelApi<RouteSupportResult>('/routes/support', {
      method: 'POST', body: JSON.stringify({ routePath: sampled, discover }), signal: controller.signal
    });
    setStatus('loading');
    void (async () => {
      try {
        let current = await request(false);
        if (controller.signal.aborted) return;
        setResult(current);
        // Ask OpenStreetMap only for the parts of the road nobody looked up recently.
        for (let round = 0; round < MAX_DISCOVERY_ROUNDS; round++) {
          setStatus('searching');
          try { current = await request(true); }
          catch (error) {
            if (!(error instanceof FuelApiError && error.status === 429) || controller.signal.aborted) throw error;
            await wait(RATE_LIMIT_WAIT_MS, controller.signal);
            if (controller.signal.aborted) return;
            continue;
          }
          if (controller.signal.aborted) return;
          setResult(current);
          if (!current.pending) break;
        }
        setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus(current => current === 'loading' ? 'error' : 'ready');
      }
    })();
    return () => controller.abort();
  }, [key]);

  const items = useMemo(() => result?.groups?.[group] ?? [], [result, group]);
  useEffect(() => { onShowOnMap?.(items); }, [items, onShowOnMap]);
  useEffect(() => setShown(PAGE), [group]);
  const included = (item: RouteSupportItem) => stops.some(stop => stop.location.id === item.id);
  const meta = ROUTE_SUPPORT_GROUPS.find(entry => entry.id === group)!;

  return <section aria-label="Pelo caminho" className="rounded-xl border border-slate-200 bg-white px-3 py-3 space-y-3">
    <div>
      <h3 className="text-sm font-bold text-slate-900">Pelo caminho</h3>
      <p className="text-xs text-slate-600">Onde abastecer, comer, dormir, passear e pedir ajuda ao longo da viagem.</p>
    </div>
    <div role="group" aria-label="Tipo de parada" className="flex gap-2 overflow-x-auto pb-1">
      {ROUTE_SUPPORT_GROUPS.map(entry => {
        const Icon = ICONS[entry.id], count = result?.groups?.[entry.id]?.length ?? 0, selected = entry.id === group;
        return <button key={entry.id} type="button" aria-pressed={selected} onClick={() => setGroup(entry.id)}
          className={`min-h-11 shrink-0 rounded-full border px-3 text-xs font-semibold flex items-center gap-1.5 ${selected
            ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 bg-white text-slate-800'}`}>
          <Icon size={15} aria-hidden="true"/>{entry.label}{result ? ` (${count})` : ''}
        </button>;
      })}
    </div>
    {status === 'loading' && <p role="status" className="text-xs text-slate-600">Buscando lugares no caminho…</p>}
    {status === 'searching' && <p role="status" className="text-xs text-slate-600">Procurando mais lugares ao longo da rota…</p>}
    {status === 'error' && <p role="alert" className="text-xs text-rose-700">Não foi possível consultar os lugares do caminho agora.</p>}
    {result?.mapUnavailable && <p className="text-xs text-amber-800">O mapa do OpenStreetMap não respondeu; mostrando os lugares que o RUAVO já conhece.</p>}
    {result && items.length === 0 && status !== 'loading' && status !== 'searching' && <p className="text-xs text-slate-600">{meta.empty}</p>}
    {items.length > 0 && <ul className="divide-y" aria-label={`Lugares para ${meta.label.toLowerCase()}`}>
      {items.slice(0, shown).map(item => {
        const added = included(item);
        return <li key={item.id} className="flex items-center justify-between gap-2 py-2">
          <div className="min-w-0">
            {onFocus ? <button type="button" onClick={() => onFocus(item)} aria-label={`Ver ${item.name} no mapa`}
              className="block max-w-full text-left text-sm font-bold text-slate-900 truncate underline decoration-slate-300 underline-offset-2">{item.name}</button>
              : <strong className="block text-sm text-slate-900 truncate">{item.name}</strong>}
            <p className="text-xs text-slate-600">
              {ROUTE_SUPPORT_KIND_LABELS[item.kind] ?? 'Local'} · {formatRouteSupportDistance(item)}
              {item.verified && <span className="ml-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">Verificado</span>}
            </p>
            {item.group === 'safety' && item.phone && <a href={`tel:${item.phone.replace(/[^0-9+]/g, '')}`}
              className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-blue-800"><Phone size={13}/>{item.phone}</a>}
          </div>
          <button type="button" disabled={busy} aria-label={`${added ? 'Remover' : 'Adicionar'} parada ${item.name}`}
            className="min-h-11 shrink-0 rounded-lg border px-3 text-xs font-semibold text-blue-800 disabled:opacity-50"
            onClick={() => onToggle(item)}>{added ? 'Remover' : 'Adicionar parada'}</button>
        </li>;
      })}
    </ul>}
    {items.length > shown && <button type="button" onClick={() => setShown(value => value + PAGE)}
      className="min-h-11 w-full rounded-lg border border-slate-300 text-xs font-semibold text-slate-800">
      Mostrar mais ({items.length - shown})</button>}
  </section>;
}
