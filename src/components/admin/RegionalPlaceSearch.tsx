import { useRef, useState } from 'react';
import { fuelApi } from '../../services/fuelApi';
import type { Municipality, Place } from '../../types/admin';
import { buttonClass, inputClass } from './shared';

type Candidate = Place & { registered: boolean };
const categories = [['hotel', 'Hotéis'], ['inn', 'Pousadas'], ['fuel', 'Postos de combustível']] as const;

export function RegionalPlaceSearch({ city, onCityChange, onAddPlace, busy, showDiscovery }: {
  city: Municipality | null; onCityChange: (city: Municipality | null) => void;
  onAddPlace: (body: unknown) => Promise<void>; busy: boolean; showDiscovery: boolean;
}) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<(typeof categories)[number][0]>('hotel');
  const [cities, setCities] = useState<Municipality[]>([]);
  const [places, setPlaces] = useState<Candidate[] | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const discovery = useRef(0);

  const chooseCity = (next: Municipality | null) => {
    discovery.current++;
    setCities([]); setPlaces(null); setError(''); setMessage('');
    setQuery(next ? `${next.name}, ${next.uf}` : '');
    onCityChange(next);
  };
  const findPlaces = async () => {
    if (!city || pending) return;
    const request = ++discovery.current;
    setPending(true); setPlaces(null); setError('');
    try {
      const result = await fuelApi<{ items: Candidate[] }>('/admin/places/discover', {
        method: 'POST', body: JSON.stringify({ municipality: city.code, kind })
      });
      if (request === discovery.current) setPlaces(result.items);
    } catch (error) { if (request === discovery.current) setError((error as Error).message); }
    finally { setPending(false); }
  };

  return <section aria-label="Buscar locais por município" className="rounded-2xl border bg-white p-4 space-y-3">
    <form className="flex flex-wrap items-end gap-2" onSubmit={async event => {
      event.preventDefault();
      if (query.trim().length < 2 || pending) return;
      setPending(true); setCities([]); setError(''); setMessage('');
      try {
        const result = await fuelApi<{ items: Municipality[] }>(`/admin/places/municipalities?q=${encodeURIComponent(query.trim())}`);
        if (result.items.length === 1) chooseCity(result.items[0]);
        else if (result.items.length) setCities(result.items);
        else setMessage('Nenhum município encontrado.');
      } catch (error) { setError((error as Error).message); }
      finally { setPending(false); }
    }}>
      <label className="min-w-48 flex-1 text-xs font-semibold">Município ou UF
        <input maxLength={100} value={query} onChange={event => setQuery(event.target.value)} placeholder="Ex. São Tomé das Letras, MG"
          className={`${inputClass} mt-1`} />
      </label>
      <button className={buttonClass} disabled={pending || busy || query.trim().length < 2}>Buscar região</button>
    </form>
    {!!cities.length && <ul className="flex flex-wrap gap-2">{cities.map(item => <li key={item.code}>
      <button type="button" className={buttonClass} onClick={() => chooseCity(item)}>{item.name}, {item.uf}</button>
    </li>)}</ul>}
    {city && <div className="flex items-center justify-between gap-2 text-sm">
      <p><strong>{city.name}, {city.uf}</strong> · Cadastros em até 25 km</p>
      <button type="button" className="min-h-11 px-2 text-sm font-semibold text-emerald-800" onClick={() => chooseCity(null)}>Limpar região</button>
    </div>}
    {city && showDiscovery && <div className="flex flex-wrap items-end gap-2">
      <label className="text-xs font-semibold">Categoria para buscar no mapa
        <select aria-label="Categoria para buscar no mapa" value={kind} disabled={pending || busy} className={`${inputClass} mt-1`}
          onChange={event => { setKind(event.target.value as typeof kind); setPlaces(null); setError(''); }}>
          {categories.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <button type="button" className={`${buttonClass} bg-emerald-700 text-white`} disabled={pending || busy}
        onClick={() => void findPlaces()}>Achar locais no mapa</button>
    </div>}
    {pending && <p role="status" className="text-xs text-slate-600">Buscando…</p>}
    {message && <p role="status" className="text-sm text-slate-600">{message}</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {showDiscovery && places && (places.length ? <ul aria-label="Locais encontrados no mapa" className="divide-y max-h-80 overflow-auto">
      {places.map(place => <li key={place.id} className="flex items-center justify-between gap-2 py-2 text-sm">
        <div><a href={place.sourceUrl} target="_blank" rel="noopener noreferrer" className="font-semibold underline">{place.name}</a>
          {place.address && <p className="text-xs text-slate-600">{place.address}</p>}</div>
        {place.registered ? <span className="shrink-0 text-xs text-slate-600">Já cadastrado</span> :
          <button type="button" className={buttonClass} disabled={busy} onClick={async () => {
            try {
              await onAddPlace({ reference: place.sourceUrl, expectedKind: place.kind });
              setPlaces(current => current?.map(item => item.id === place.id ? { ...item, registered: true } : item) ?? null);
            } catch { /* The record form shows the API error. */ }
          }}>Cadastrar</button>}
      </li>)}
    </ul> : <p role="status" className="text-sm text-slate-600">Nenhum local dessa categoria no mapa em até 10 km.</p>)}
  </section>;
}
