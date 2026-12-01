import React, { useEffect, useRef, useState } from 'react';
import type L from 'leaflet';
import { getCurrentDeviceLocation } from '../../services/locationService';
import { TILE_PROVIDERS } from '../../services/mapStyles';
import { isTouristPlace, type PLACE_KINDS } from '../../types/admin';
import { buttonClass, inputClass } from './shared';
import { TourismPurposeSelect } from './TourismPurposeSelect';
import 'leaflet/dist/leaflet.css';

type Coordinates = [number, number];

function PlacePinMap({ reference, point, onPick }: {
  reference: Coordinates | null; point: Coordinates | null; onPick: (coords: Coordinates) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const pickCenter = useRef<(() => void) | null>(null);
  const [initial] = useState(() => ({ center: point ?? reference, point }));
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let closed = false;
    let map: L.Map | undefined;
    void import('leaflet').then(({ default: leaflet }) => {
      if (closed || !container.current) return;
      const active = leaflet.map(container.current, { scrollWheelZoom: false, maxZoom: TILE_PROVIDERS.light.maxZoom });
      map = active;
      active.setView(initial.center ?? [-14.2, -51.9], initial.center ? 17 : 4);
      leaflet.tileLayer(TILE_PROVIDERS.light.url, TILE_PROVIDERS.light).addTo(active);
      const pin = leaflet.circleMarker(initial.point ?? active.getCenter(), {
        radius: 8, color: '#fff', weight: 2, fillColor: '#2563eb', fillOpacity: 1, interactive: false
      });
      if (initial.point) pin.addTo(active);
      const mark = (latLng: L.LatLng) => {
        const { lat, lng } = latLng.wrap();
        pin.setLatLng(latLng).addTo(active);
        onPick([lat, lng]);
      };
      active.on('click', event => mark(event.latlng));
      pickCenter.current = () => mark(active.getCenter());
      setReady(true);
    }).catch(() => { if (!closed) setError('Não foi possível abrir o mapa.'); });
    return () => { closed = true; pickCenter.current = null; map?.remove(); };
  }, [initial, onPick]);

  return <div className="space-y-2">
    <p className="text-xs text-slate-600">Toque na entrada do estabelecimento para marcar o ponto.</p>
    <div className="isolate h-64 overflow-hidden rounded-xl border bg-slate-100">
      <div ref={container} aria-label="Mapa para marcar estabelecimento" className="h-full w-full" />
    </div>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    <button type="button" disabled={!ready} className={buttonClass} onClick={() => pickCenter.current?.()}>Usar centro do mapa</button>
  </div>;
}

export function QuickPlaceForm({ kinds, busy, onSave }: {
  kinds: readonly (typeof PLACE_KINDS)[number][]; busy: boolean; onSave: (body: unknown) => Promise<void>;
}) {
  const [name, setName] = useState(''), [kind, setKind] = useState('');
  const [tourismPurpose, setTourismPurpose] = useState('');
  const [gps, setGps] = useState<Coordinates | null>(null);
  const [point, setPoint] = useState<Coordinates | null>(null);
  const [showMap, setShowMap] = useState(false);
  const [gpsAttempt, setGpsAttempt] = useState(0), [locating, setLocating] = useState(true);
  const [gpsError, setGpsError] = useState(''), [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void getCurrentDeviceLocation().then(location => {
      if (active) setGps(location.coords);
    }).catch(error => {
      if (active) setGpsError((error as Error).message);
    }).finally(() => { if (active) setLocating(false); });
    return () => { active = false; };
  }, [gpsAttempt]);

  const coords = point ?? (showMap ? null : gps);
  return <form aria-label="Adicionar estabelecimento" className="bg-white border rounded-2xl p-5 space-y-4"
    onSubmit={async event => {
      event.preventDefault();
      if (!coords || !kind || !name.trim() || busy) return;
      setError('');
      try {
        const [lat, lng] = coords;
        await onSave({ name: name.trim(), kind, lat, lng, positionSource: point ? 'map' : 'gps', tourismPurpose: isTouristPlace(kind) ? tourismPurpose : '' });
        setName(''); setKind(''); setTourismPurpose(''); setShowMap(false);
      } catch (error) { setError((error as Error).message); }
    }}>
    <h3 className="font-bold">Adicionar estabelecimento</h3>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={buttonClass} disabled={locating || busy} onClick={() => {
        setGps(null); setPoint(null); setShowMap(false); setGpsError(''); setLocating(true);
        setGpsAttempt(attempt => attempt + 1);
      }}>Usar minha localização</button>
      <button type="button" className={buttonClass} disabled={busy} aria-expanded={showMap}
        onClick={() => setShowMap(open => !open)}>{showMap ? 'Fechar mapa' : 'Marcar no mapa'}</button>
    </div>
    {showMap && <PlacePinMap reference={gps} point={point} onPick={setPoint} />}
    {coords ? <p role="status" className="text-sm text-emerald-800">
      {point ? 'Ponto marcado no mapa' : 'Localização pelo GPS'} · {coords[0].toFixed(6)}, {coords[1].toFixed(6)}
    </p> : !showMap && (locating ? <p role="status" className="text-sm text-slate-600">Buscando localização pelo GPS…</p>
      : gpsError && <p role="alert" className="text-sm text-rose-700">{gpsError}</p>)}
    <div className="grid gap-3 md:grid-cols-2">
      <label className="text-xs font-semibold">Categoria
        <select required aria-label="Categoria" disabled={busy} className={`${inputClass} mt-1`} value={kind} onChange={event => setKind(event.target.value)}>
          <option value="">Selecione a categoria</option>
          {kinds.map(option => <option key={option.id} value={option.id}>{option.icon} {option.label}</option>)}
        </select>
      </label>
      <label className="text-xs font-semibold">Nome do estabelecimento
        <input required disabled={busy} maxLength={150} value={name} onChange={event => setName(event.target.value)} className={`${inputClass} mt-1`} />
      </label>
    </div>
    {isTouristPlace(kind) && <TourismPurposeSelect value={tourismPurpose} onChange={setTourismPurpose} disabled={busy} />}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    <button disabled={busy || !coords || !kind || !name.trim()} className={`${buttonClass} bg-emerald-700 text-white`}>
      {busy ? 'Cadastrando…' : 'Salvar estabelecimento'}
    </button>
  </form>;
}
