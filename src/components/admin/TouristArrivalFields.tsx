import React, { useState } from 'react';
import { fuelApi } from '../../services/fuelApi';
import { PLACE_KINDS, type Place } from '../../types/admin';
import { buttonClass, inputClass } from './shared';

export const SUPPORT_RADIUS_OPTIONS = [3, 5, 8, 15, 25] as const;
export type ArrivalDraft = { arrivalLat: string; arrivalLng: string; supportRadiusKm: string };
export const arrivalDraft = (place?: Pick<Place, 'arrivalLat' | 'arrivalLng' | 'supportRadiusKm'>): ArrivalDraft => ({
  arrivalLat: place?.arrivalLat === undefined ? '' : String(place.arrivalLat),
  arrivalLng: place?.arrivalLng === undefined ? '' : String(place.arrivalLng),
  supportRadiusKm: place?.supportRadiusKm === undefined ? '' : String(place.supportRadiusKm)
});
/** Empty strings clear the stored values on the server. */
export const arrivalBody = (draft: ArrivalDraft) => ({
  arrivalLat: draft.arrivalLat.trim() || null, arrivalLng: draft.arrivalLng.trim() || null,
  supportRadiusKm: draft.supportRadiusKm ? Number(draft.supportRadiusKm) : null
});

export function TouristArrivalFields({ value, onChange, disabled }: {
  value: ArrivalDraft; onChange: (value: ArrivalDraft) => void; disabled?: boolean;
}) {
  const set = (key: keyof ArrivalDraft, next: string) => onChange({ ...value, [key]: next });
  return <fieldset className="space-y-2 rounded-xl border border-emerald-100 bg-emerald-50/40 p-3">
    <legend className="px-1 text-xs font-bold text-emerald-900">Chegada e apoio ao viajante</legend>
    <p className="text-xs text-slate-600">Ponto de chegada é onde o carro para (estacionamento ou entrada). A rota termina nele. Deixe vazio se for o mesmo local da atração.</p>
    <div className="grid gap-3 md:grid-cols-2">
      <label className="text-xs font-semibold">Latitude da chegada<input inputMode="decimal" disabled={disabled} value={value.arrivalLat}
        onChange={event => set('arrivalLat', event.target.value)} placeholder="Opcional" className={`${inputClass} mt-1`} /></label>
      <label className="text-xs font-semibold">Longitude da chegada<input inputMode="decimal" disabled={disabled} value={value.arrivalLng}
        onChange={event => set('arrivalLng', event.target.value)} placeholder="Opcional" className={`${inputClass} mt-1`} /></label>
    </div>
    <label className="block text-xs font-semibold">Raio para hotéis, pousadas e postos
      <select aria-label="Raio para hotéis, pousadas e postos" disabled={disabled} value={value.supportRadiusKm}
        onChange={event => set('supportRadiusKm', event.target.value)} className={`${inputClass} mt-1`}>
        <option value="">Padrão (8 km)</option>
        {SUPPORT_RADIUS_OPTIONS.map(km => <option key={km} value={km}>{km} km{km <= 3 ? ' (centro da cidade)' : km >= 15 ? ' (área rural)' : ''}</option>)}
      </select>
    </label>
  </fieldset>;
}

type ImportResult = { hotel: number; inn: number; fuel: number; existing: number; radiusKm: number; items: Place[] };

/** Brings real OSM lodging and fuel stations around the destination into the catalog. */
export function TravelSupportImport({ placeId }: { placeId: string }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  return <section className="space-y-2 border-t pt-4" aria-label="Hotéis, pousadas e postos perto do destino">
    <h4 className="text-sm font-bold">Hotéis, pousadas e postos perto do destino</h4>
    <p className="text-xs text-slate-600">Busca no OpenStreetMap dentro do raio de apoio e cadastra os que faltam. Cadastros existentes não são alterados. Salve o cadastro antes se mudou o raio ou a chegada.</p>
    <button type="button" disabled={busy} className={buttonClass} onClick={async () => {
      setBusy(true); setError('');
      try { setResult(await fuelApi<ImportResult>(`/admin/places/${encodeURIComponent(placeId)}/support-import`, { method: 'POST', body: '{}' })); }
      catch (failure) { setError((failure as Error).message); }
      finally { setBusy(false); }
    }}>{busy ? 'Buscando…' : 'Importar os que faltam'}</button>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {result && <div role="status" className="space-y-1 text-sm">
      <p className="text-emerald-800">Novos em {result.radiusKm} km: {result.hotel} hotéis, {result.inn} pousadas e {result.fuel} postos. {result.existing} já estavam cadastrados.</p>
      {result.items.length ? <ul className="list-disc pl-5 text-xs text-slate-700">
        {result.items.map(item => <li key={item.id}>{PLACE_KINDS.find(kind => kind.id === item.kind)?.icon} {item.name}</li>)}
      </ul> : <p className="text-xs text-slate-600">Nenhum hotel, pousada ou posto no raio. Aumente o raio e tente de novo.</p>}
    </div>}
  </section>;
}
