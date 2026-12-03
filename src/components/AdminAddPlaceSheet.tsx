import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crosshair, MapPin, X } from 'lucide-react';
import type L from 'leaflet';
import { fuelApi } from '../services/fuelApi';
import { getCurrentDeviceLocation } from '../services/locationService';
import { TILE_PROVIDERS } from '../services/mapStyles';
import { PLACE_KINDS } from '../types/admin';
import { adminPlaceAddress, adminPlaceName, validHouseNumber } from '../services/adminQuickPlace';
import 'leaflet/dist/leaflet.css';

type Coordinates = [number, number];
type StreetLookup = { street: string; city: string; uf: string };
const KINDS = PLACE_KINDS.filter(kind => kind.id !== 'city');
const input = 'mt-1 block w-full rounded-xl border border-slate-300 bg-white p-3 text-[15px] font-normal text-slate-900';

/** Full-screen map: the pin stays fixed in the center and the admin drags the map under it. */
function CenterPinMap({ start, onConfirm, onCancel }: {
  start: Coordinates | null; onConfirm: (point: Coordinates) => void; onCancel: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const [center, setCenter] = useState<Coordinates | null>(start);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    let resize: ReturnType<typeof setTimeout> | undefined;
    void import('leaflet').then(({ default: leaflet }) => {
      if (disposed || !container.current) return;
      const map = leaflet.map(container.current, { zoomControl: true, maxZoom: TILE_PROVIDERS.light.maxZoom })
        .setView(start ?? [-14.2, -51.9], start ? 18 : 4);
      mapRef.current = map;
      leaflet.tileLayer(TILE_PROVIDERS.light.url, TILE_PROVIDERS.light).addTo(map);
      const update = () => { const { lat, lng } = map.getCenter().wrap(); setCenter([lat, lng]); };
      map.on('move', update);
      map.on('click', event => map.panTo(event.latlng));
      update();
      resize = setTimeout(() => map.invalidateSize(), 100);
    }).catch(() => { if (!disposed) setError('Não foi possível abrir o mapa agora.'); });
    return () => { disposed = true; if (resize) clearTimeout(resize); mapRef.current?.remove(); mapRef.current = null; };
  }, [start]);

  return <div className="fixed inset-0 z-[330] flex flex-col bg-white" role="dialog" aria-modal="true" aria-label="Marcar ponto no mapa">
    <header className="flex items-center gap-3 border-b px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))]">
      <button type="button" onClick={onCancel} aria-label="Voltar sem marcar" className="rounded-full border p-2"><X size={20} /></button>
      <div className="min-w-0">
        <h2 className="text-[17px] font-extrabold text-slate-900">Marcar no mapa</h2>
        <p className="text-xs text-slate-600">Arraste o mapa até a agulha ficar na entrada do local.</p>
      </div>
    </header>
    <div className="relative flex-1">
      <div ref={container} className="absolute inset-0" data-testid="admin-place-map" />
      <div className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center" aria-hidden="true">
        <span className="relative -translate-y-5 drop-shadow-[0_3px_3px_#0f172a70]">
          <MapPin size={44} strokeWidth={2.4} fill="#dc2626" stroke="#ffffff" />
          <span className="absolute left-[17px] top-[14px] h-2 w-2 rounded-full bg-white" />
        </span>
        <span className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-700/50" />
      </div>
      {start && <button type="button" aria-label="Voltar para minha localização"
        className="absolute bottom-4 right-4 z-[600] rounded-full bg-white p-3 shadow-lg border"
        onClick={() => mapRef.current?.setView(start, 18)}><Crosshair size={22} /></button>}
    </div>
    <footer className="space-y-2 border-t p-4 pb-[max(16px,env(safe-area-inset-bottom))]">
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {center && <p className="text-center text-xs text-slate-600">{center[0].toFixed(6)}, {center[1].toFixed(6)}</p>}
      <button type="button" disabled={!center} onClick={() => center && onConfirm(center)}
        className="min-h-12 w-full rounded-xl bg-blue-700 font-bold text-white disabled:opacity-40">Usar este ponto</button>
    </footer>
  </div>;
}

export function AdminAddPlaceSheet({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [coords, setCoords] = useState<Coordinates | null>(null);
  const [source, setSource] = useState<'gps' | 'map'>('gps');
  const [locating, setLocating] = useState(true);
  const [gpsError, setGpsError] = useState('');
  const [street, setStreet] = useState(''), [city, setCity] = useState(''), [uf, setUf] = useState('');
  const [streetLoading, setStreetLoading] = useState(false), [streetError, setStreetError] = useState('');
  const [number, setNumber] = useState(''), [kind, setKind] = useState(''), [name, setName] = useState('');
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const lookup = useRef(0);

  const findStreet = useCallback((point: Coordinates) => {
    const request = ++lookup.current;
    setStreetLoading(true); setStreetError('');
    void fuelApi<StreetLookup>(`/admin/places/street?lat=${point[0]}&lng=${point[1]}`).then(result => {
      if (request !== lookup.current) return;
      setStreet(result.street || ''); setCity(result.city || ''); setUf(result.uf || '');
      if (!result.street) setStreetError('Nenhuma rua com nome perto deste ponto. Digite a rua.');
    }).catch(failure => { if (request === lookup.current) setStreetError((failure as Error).message); })
      .finally(() => { if (request === lookup.current) setStreetLoading(false); });
  }, []);

  const locate = useCallback(() => {
    setLocating(true); setGpsError('');
    void getCurrentDeviceLocation().then(location => {
      setCoords(location.coords); setSource('gps'); findStreet(location.coords);
    }).catch(failure => setGpsError((failure as Error).message)).finally(() => setLocating(false));
  }, [findStreet]);
  useEffect(() => { locate(); }, [locate]);

  const numberOk = validHouseNumber(number);
  const ready = Boolean(coords && kind && numberOk && !busy);
  const save = async () => {
    if (!coords || !ready) return;
    setBusy(true); setError('');
    try {
      const label = KINDS.find(option => option.id === kind)?.label ?? 'Local';
      const finalName = adminPlaceName(name, label);
      await fuelApi('/admin/places', { method: 'POST', body: JSON.stringify({
        name: finalName, kind, lat: coords[0], lng: coords[1], positionSource: source,
        address: adminPlaceAddress({ street, number, city, uf })
      }) });
      onSaved(`Ponto salvo no mapa: ${finalName}.`);
    } catch (failure) { setError((failure as Error).message); setBusy(false); }
  };

  return createPortal(<>
    <div className="fixed inset-0 z-[320] flex items-end justify-center bg-slate-950/60 sm:items-center" role="presentation"
      onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-label="Adicionar ponto"
        className="max-h-[94dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-[28px] bg-white p-5 pb-[max(20px,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-[28px]">
        <header className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-extrabold text-slate-900">Adicionar ponto</h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Fechar" className="rounded-full border p-2"><X size={18} /></button>
        </header>

        <div className="rounded-2xl bg-slate-50 p-3 text-sm">
          {locating ? <p role="status" className="text-slate-700">Buscando sua localização…</p>
            : coords ? <p role="status" className="font-semibold text-emerald-800">
              {source === 'map' ? 'Ponto marcado no mapa' : 'Sua localização atual'} · {coords[0].toFixed(5)}, {coords[1].toFixed(5)}
            </p>
            : <p role="alert" className="text-rose-700">{gpsError || 'Localização indisponível.'} Use “Marcar no mapa”.</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => setPicking(true)}
              className="flex items-center gap-1 rounded-xl bg-blue-700 px-3 py-2 font-bold text-white"><MapPin size={16} /> Marcar no mapa</button>
            <button type="button" disabled={busy || locating} onClick={locate}
              className="flex items-center gap-1 rounded-xl border px-3 py-2 font-bold text-slate-800"><Crosshair size={16} /> Usar minha localização</button>
          </div>
        </div>

        <label className="block text-sm font-semibold text-slate-800">Rua
          <input value={street} maxLength={150} disabled={busy} onChange={event => setStreet(event.target.value)}
            placeholder={streetLoading ? 'Procurando o nome da rua…' : 'Nome da rua'} className={input} />
          {streetError && !streetLoading && <span className="mt-1 block text-xs font-normal text-amber-800">{streetError}</span>}
          {(city || uf) && <span className="mt-1 block text-xs font-normal text-slate-600">{[city, uf].filter(Boolean).join(' - ')}</span>}
        </label>
        <label className="block text-sm font-semibold text-slate-800">Número (opcional)
          <input value={number} maxLength={7} inputMode="numeric" disabled={busy} onChange={event => setNumber(event.target.value)}
            placeholder="Ex.: 120" className={input} />
          {!numberOk && <span className="mt-1 block text-xs font-normal text-rose-700">Use só o número, por exemplo 120 ou 120A.</span>}
        </label>
        <label className="block text-sm font-semibold text-slate-800">Tipo de estabelecimento
          <select required value={kind} disabled={busy} onChange={event => setKind(event.target.value)} className={input}>
            <option value="">Selecione o tipo</option>
            {KINDS.map(option => <option key={option.id} value={option.id}>{option.icon} {option.label}</option>)}
          </select>
        </label>
        <label className="block text-sm font-semibold text-slate-800">Nome (opcional)
          <input value={name} maxLength={150} disabled={busy} onChange={event => setName(event.target.value)}
            placeholder="Se deixar vazio, usamos o tipo" className={input} />
        </label>

        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <button type="button" disabled={!ready} onClick={() => void save()}
          className="min-h-12 w-full rounded-xl bg-emerald-700 font-bold text-white disabled:opacity-40">
          {busy ? 'Salvando…' : 'Salvar ponto'}
        </button>
      </section>
    </div>
    {picking && <CenterPinMap start={coords} onCancel={() => setPicking(false)}
      onConfirm={point => { setPicking(false); setCoords(point); setSource('map'); findStreet(point); }} />}
  </>, document.body);
}
