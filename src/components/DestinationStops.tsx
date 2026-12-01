import { useEffect, useState } from 'react';
import type { Place } from '../types/admin';
import type { MandatoryStop } from '../types/itinerary';
import { fuelApi } from '../services/fuelApi';

const categories = { hotel: 'Hotel', inn: 'Pousada', fuel: 'Posto de combustível' };

export function DestinationStops({ id, stops, busy, onToggle }: {
  id: string; stops: MandatoryStop[]; busy: boolean; onToggle: (place: Place) => void;
}) {
  const [result, setResult] = useState<{ items: Place[]; unavailable?: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fuelApi<{ items: Place[] }>(`/places/${encodeURIComponent(id)}/travel-support`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult(data); })
      .catch(() => { if (!controller.signal.aborted) setResult({ items: [], unavailable: true }); });
    return () => controller.abort();
  }, [id]);

  return <details className="rounded-xl border border-slate-200 bg-white px-3 py-2">
    <summary className="min-h-11 py-2 text-sm font-bold text-slate-900 cursor-pointer">Hotéis, pousadas e postos</summary>
    {!result && <p role="status" className="pb-2 text-xs text-slate-600">Buscando locais perto do destino…</p>}
    {result?.items.length === 0 && <p className="pb-2 text-xs text-slate-600">{result.unavailable
      ? 'Não foi possível consultar os locais próximos.'
      : 'Nenhum hotel, pousada ou posto cadastrado perto do destino.'}</p>}
    {!!result?.items.length && <ul className="divide-y">
      {result.items.map(place => {
        const included = stops.some(stop => stop.location.id === place.id);
        return <li key={place.id} className="flex items-center justify-between gap-2 py-2">
          <div className="min-w-0">
            <strong className="block text-sm">{place.name}</strong>
            <p className="text-xs text-slate-600">{categories[place.kind as keyof typeof categories]}</p>
          </div>
          <button type="button" disabled={busy} aria-label={`${included ? 'Remover' : 'Adicionar'} parada ${place.name}`}
            className="min-h-11 shrink-0 rounded-lg border px-3 text-xs font-semibold text-blue-800 disabled:opacity-50"
            onClick={() => onToggle(place)}>{included ? 'Remover' : 'Adicionar parada'}</button>
        </li>;
      })}
    </ul>}
  </details>;
}
