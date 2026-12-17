import { isFreshSosLocation,isUsableForPoliceLookup,googleMapsDirectionsUrl,wazeDirectionsUrl,whatsAppSosUrl,openSosLink,copySosMessage,normalizeContactPhone } from '../services/sos';
import { distanceBetweenKm } from '../services/gpsTracking';
import { useModalScrollLock } from '../hooks/useModalScrollLock';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EmergencyContact } from '../types';
import { useDeviceLocation } from '../hooks/useDeviceLocation';
import { fuelApi, FuelApiError } from '../services/fuelApi';
import { isFreshGpsFix } from '../services/gpsFreshness';
import type { DeviceLocation } from '../services/locationService';
import { POLICE_ROUTE_BLUE, POLICE_ROUTE_RED, type NearbyPoliceStation, type PoliceRoute } from '../types/policeRoute';
import { 
  AlertOctagon, 
  Phone, 
  Share2, 
  X, 
  MapPin, 
  ShieldAlert,
  Check,
  Copy,
  Navigation
} from 'lucide-react';

const POLICE_ROUTE_TIMEOUT_MS = 6_000;

/** The native bridge ignores AbortSignal, so a timeout must also settle the UI promise. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Tempo esgotado', 'AbortError')); return; }
    signal.addEventListener('abort', () => reject(new DOMException('Tempo esgotado', 'AbortError')), { once: true });
    promise.then(resolve, reject);
  });
}

interface SosModalProps {
  emergencyContacts: EmergencyContact[];
  isOpen: boolean;
  onClose: () => void;
  policeNavigation?: {
    tripId: string;
    route?: PoliceRoute;
    position: DeviceLocation | null;
    onRouteChange: (route: PoliceRoute | null) => void;
  };
}

function hasPreciseLocation(fix: DeviceLocation | null): fix is DeviceLocation {
  // The road router snaps the origin within 500 m, so 300 m of GPS error is enough.
  return !!fix && isFreshGpsFix(fix.timestamp) && isFreshSosLocation(fix) && fix.accuracyMeters <= 300;
}

type PoliceSearch = { status: 'idle' | 'loading' | 'ready' | 'error'; route?: PoliceRoute; error?: string };

function PoliceRouteAction({ navigation, position, onClose }: {
  navigation: NonNullable<SosModalProps['policeNavigation']>;
  position: DeviceLocation | null;
  onClose: () => void;
}) {
  const request = useRef<AbortController | null>(null);
  const applyWhenReady = useRef(false);
  const latest = useRef({ navigation, onClose, position });
  latest.current = { navigation, onClose, position };
  const [search, setSearch] = useState<PoliceSearch>({ status: 'idle' });
  const canSearch = hasPreciseLocation(position);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const apply = (route: PoliceRoute) => {
    applyWhenReady.current = false;
    latest.current.navigation.onRouteChange(route);
    latest.current.onClose();
  };
  const start = async () => {
    const origin = latest.current.position;
    if (request.current || !hasPreciseLocation(origin)) return;
    const controller = new AbortController();
    request.current = controller;
    setSearch({ status: 'loading' });
    const timer = window.setTimeout(() => controller.abort(), POLICE_ROUTE_TIMEOUT_MS);
    try {
      const route = await untilAborted(fuelApi<PoliceRoute>('/sos/police-route', {
        method: 'POST',
        body: JSON.stringify({ originCoords: origin.coords }),
        signal: controller.signal
      }), controller.signal);
      if (controller.signal.aborted) throw new DOMException('Tempo esgotado', 'AbortError');
      if (!route?.station || !Array.isArray(route.routePath) || route.routePath.length < 2) {
        throw new Error('Rota policial indisponível.');
      }
      setSearch({ status: 'ready', route });
      if (applyWhenReady.current) apply(route);
      // Automatic: draw the route from the current position on the map right away,
      // keeping the SOS open so 190 and the contacts stay one tap away.
      else if (!latest.current.navigation.route) latest.current.navigation.onRouteChange(route);
    } catch (error) {
      applyWhenReady.current = false;
      setSearch({ status: 'error', error: controller.signal.aborted ? 'A busca da rota policial demorou. Use os botões do Google Maps ou Waze acima, ou tente novamente.' :
        error instanceof FuelApiError ? error.message :
        'Não foi possível traçar a rota policial. Confira a conexão e tente novamente.' });
    } finally {
      window.clearTimeout(timer);
      request.current = null;
    }
  };
  // Start the road route as soon as the SOS opens with a usable fix, so the tap is instant.
  useEffect(() => {
    if (!navigation.route && canSearch && search.status === 'idle') void start();
  }, [canSearch, navigation.route, search.status]);
  const loading = search.status === 'loading' && applyWhenReady.current;
  return <div className="space-y-2">
    <button type="button" className="flex w-full min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-bold text-white disabled:opacity-60"
      style={{ backgroundImage: `linear-gradient(105deg, ${POLICE_ROUTE_BLUE} 38%, #991b1b 66%, ${POLICE_ROUTE_RED})` }}
      disabled={loading || (!navigation.route && !canSearch && search.status !== 'ready')}
      aria-busy={loading}
      onClick={() => {
        if (navigation.route) { onClose(); return; }
        // A prefetched route stays valid while the vehicle is near where it was computed.
        const prefetched = search.status === 'ready' ? search.route : undefined;
        if (prefetched && !(position && distanceBetweenKm(prefetched.routePath[0], position.coords) > 0.5)) { apply(prefetched); return; }
        applyWhenReady.current = true;
        if (search.status === 'loading') setSearch({ ...search });
        else void start();
      }}>
      <ShieldAlert size={19} aria-hidden="true"/>
      {loading ? 'Buscando delegacia ou posto…' : navigation.route ? 'Ver rota até a polícia no mapa' : 'Rota até a polícia mais próxima'}
    </button>
    {navigation.route && <p className="text-slate-600" role="status">
      Rota traçada da sua posição até {navigation.route.station.name} ({navigation.route.distanceKm.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km).
      <button type="button" onClick={() => navigation.onRouteChange(null)} className="block mt-1 text-rose-700 font-bold">Remover rota policial</button>
    </p>}
    {!navigation.route && !canSearch && search.status !== 'ready' &&
      <p className="text-slate-600">Aguardando GPS preciso para traçar a rota policial.</p>}
    {search.status === 'error' && <p role="alert" className="text-rose-700">{search.error}</p>}
  </div>;
}

/** Straight-line lookup (registered units, else OpenStreetMap): answers fast, works outside navigation. */
function NearestPolice({ position, onError }: { position: DeviceLocation | null; onError: (message: string) => void }) {
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'ready' | 'error'; stations: NearbyPoliceStation[] }>({ status: 'idle', stations: [] });
  const usable = isUsableForPoliceLookup(position) ? position : null;
  const originKey = usable ? `${usable.coords[0].toFixed(3)},${usable.coords[1].toFixed(3)}` : '';
  const [attempt, setAttempt] = useState(0);
  const inFlight = useRef<AbortController | null>(null);
  const searchedFrom = useRef<[number, number] | null>(null);
  useLayoutEffect(() => () => inFlight.current?.abort(), []);
  useEffect(() => {
    if (!usable || inFlight.current) return;
    // Refresh only after moving away from the last searched origin (~300 m).
    if (searchedFrom.current && distanceBetweenKm(searchedFrom.current, usable.coords) < 0.3) return;
    const controller = new AbortController();
    inFlight.current = controller;
    searchedFrom.current = usable.coords;
    const timer = window.setTimeout(() => controller.abort(), 5_000);
    setState(current => ({ ...current, status: current.stations.length ? current.status : 'loading' }));
    untilAborted(fuelApi<{ stations: NearbyPoliceStation[] }>('/sos/nearest-police', {
      method: 'POST', body: JSON.stringify({ originCoords: usable.coords }), signal: controller.signal
    }), controller.signal).then(result => {
      if (!controller.signal.aborted) setState({ status: 'ready', stations: Array.isArray(result?.stations) ? result.stations : [] });
      else throw new Error('timeout');
    }).catch(() => {
      // Keep the last known result; a timeout or offline network is not "no station".
      searchedFrom.current = null;
      setState(current => ({ ...current, status: current.stations.length ? 'ready' : 'error' }));
    }).finally(() => { window.clearTimeout(timer); inFlight.current = null; });
  }, [originKey, attempt]);
  const nearest = state.stations[0];
  const open = (url: string) => { void openSosLink(url).catch(err => onError((err as Error).message)); };
  return <div className="p-3 rounded-2xl border border-blue-200 bg-blue-50 space-y-2" data-testid="sos-nearest-police">
    <span className="font-bold text-slate-800 uppercase tracking-wider block text-[10px]">Polícia mais próxima</span>
    {!usable && state.status === 'idle' && <p className="text-slate-600">Aguardando o GPS para localizar a delegacia mais próxima…</p>}
    {state.status === 'loading' && <p className="text-slate-600" role="status">Procurando delegacia ou posto policial…</p>}
    {state.status === 'error' && <p className="text-slate-600">Não foi possível consultar as delegacias agora. Ligue 190 em caso de emergência.
      <button type="button" onClick={() => setAttempt(value => value + 1)} className="block mt-1 text-rose-700 font-bold">Tentar novamente</button></p>}
    {state.status === 'ready' && !nearest && <p className="text-slate-600">Nenhuma delegacia encontrada num raio de 50 km. Ligue 190 ou 191 em caso de emergência.</p>}
    {nearest && <>
      <div>
        <strong className="block text-sm text-slate-900">{nearest.name}</strong>
        <span className="text-slate-600">≈ {nearest.distanceKm.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km em linha reta{nearest.address ? ` · ${nearest.address}` : ''}</span>
        {nearest.source === 'osm' && <span className="block text-[10px] text-slate-500" data-testid="sos-police-osm">Dados do OpenStreetMap, não verificados pelo RUAVO.</span>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => open(googleMapsDirectionsUrl(nearest.coords))}
          className="flex items-center justify-center gap-1.5 rounded-xl bg-white border border-slate-200 px-3 py-2 font-bold text-slate-800">
          <Navigation className="w-3.5 h-3.5" aria-hidden="true"/> Google Maps</button>
        <button type="button" onClick={() => open(wazeDirectionsUrl(nearest.coords))}
          className="flex items-center justify-center gap-1.5 rounded-xl bg-white border border-slate-200 px-3 py-2 font-bold text-slate-800">
          <Navigation className="w-3.5 h-3.5" aria-hidden="true"/> Waze</button>
      </div>
    </>}
  </div>;
}

export const SosModal: React.FC<SosModalProps> = ({
  emergencyContacts,
  isOpen,
  onClose,
  policeNavigation
}) => {
  const [copiedLink, setCopiedLink] = useState(false);
  const [actionError,setActionError]=useState('');
  useModalScrollLock(isOpen);
  const trackingPosition = policeNavigation?.position ?? null;
  const activePosition = hasPreciseLocation(trackingPosition) ? trackingPosition : null;
  const location = useDeviceLocation(isOpen && !activePosition, 'sos');

  if (!isOpen) return null;

  const position = activePosition ?? (location.status === 'ready' ? location.position : null);
  const canShare = !!position && isFreshSosLocation(position);
  const handleShareLocationWhatsApp=async(phone?:string)=>{setActionError('');try{if(!canShare)return;await openSosLink(whatsAppSosUrl(position,phone));}catch(e){setActionError((e as Error).message);}};
  const handleCopyCoords=async()=>{setActionError('');try{if(!canShare)return;await copySosMessage(position);setCopiedLink(true);setTimeout(()=>setCopiedLink(false),2500);}catch{setActionError('Não foi possível copiar. Tente abrir a mensagem no WhatsApp.');}};

  return (
    <div role="dialog" aria-modal="true" aria-label="SOS" className="fixed inset-0 z-60 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/80 backdrop-blur-sm animate-in fade-in">
      <div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl border border-rose-200 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="p-4 bg-rose-600 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <AlertOctagon className="w-6 h-6 animate-pulse" />
            <div>
              <h3 className="text-sm font-black tracking-wide uppercase">
                SOS — Preciso de Ajuda
              </h3>
              <p className="text-[11px] text-rose-100">
                Acesso a socorro rodoviário e contatos familiares.
              </p>
            </div>
          </div>
          <button aria-label="Fechar SOS" onClick={onClose} className="p-1 rounded-full hover:bg-rose-700 text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200" role="status">
            {canShare ? `Localização obtida pelo GPS (precisão aproximada: ${Math.round(position.accuracyMeters)} m).` : location.error || 'Buscando sua localização pelo GPS...'}
            {location.error && <button onClick={location.retry} className="block mt-2 text-rose-700 font-bold">Tentar novamente</button>}
          </div>
          <NearestPolice position={position ?? location.lastKnownPosition} onError={setActionError}/>
          {policeNavigation && <PoliceRouteAction key={policeNavigation.tripId} navigation={policeNavigation}
            position={position} onClose={onClose}/>}
          {/* Direct Public Emergency Hotlines in Brazil */}
          <div className="space-y-2">
            <span className="font-bold text-slate-800 uppercase tracking-wider block text-[10px]">
              Serviços Públicos de Emergência (Brasil)
            </span>
            <div className="grid grid-cols-2 gap-2">
              <a
                href="tel:190" onClick={e=>{e.preventDefault();void openSosLink('tel:190').catch(err=>setActionError(err.message));}}
                className="p-3 rounded-2xl bg-slate-50 border border-slate-200 hover:border-rose-300 text-slate-900 font-bold flex items-center justify-between transition-colors"
              >
                <div>
                  <span className="block text-rose-700">Polícia Militar</span>
                  <span className="text-base font-extrabold">190</span>
                </div>
                <Phone className="w-4 h-4 text-rose-600" />
              </a>

              <a
                href="tel:191" onClick={e=>{e.preventDefault();void openSosLink('tel:191').catch(err=>setActionError(err.message));}}
                className="p-3 rounded-2xl bg-slate-50 border border-slate-200 hover:border-rose-300 text-slate-900 font-bold flex items-center justify-between transition-colors"
              >
                <div>
                  <span className="block text-rose-700">Polícia Rodoviária</span>
                  <span className="text-base font-extrabold">191</span>
                </div>
                <Phone className="w-4 h-4 text-rose-600" />
              </a>

              <a
                href="tel:192" onClick={e=>{e.preventDefault();void openSosLink('tel:192').catch(err=>setActionError(err.message));}}
                className="p-3 rounded-2xl bg-slate-50 border border-slate-200 hover:border-rose-300 text-slate-900 font-bold flex items-center justify-between transition-colors"
              >
                <div>
                  <span className="block text-rose-700">SAMU (Resgate)</span>
                  <span className="text-base font-extrabold">192</span>
                </div>
                <Phone className="w-4 h-4 text-rose-600" />
              </a>

              <a
                href="tel:193" onClick={e=>{e.preventDefault();void openSosLink('tel:193').catch(err=>setActionError(err.message));}}
                className="p-3 rounded-2xl bg-slate-50 border border-slate-200 hover:border-rose-300 text-slate-900 font-bold flex items-center justify-between transition-colors"
              >
                <div>
                  <span className="block text-rose-700">Bombeiros</span>
                  <span className="text-base font-extrabold">193</span>
                </div>
                <Phone className="w-4 h-4 text-rose-600" />
              </a>
            </div>
          </div>

          {/* Share location with family contacts */}
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <span className="font-bold text-slate-800 uppercase tracking-wider block text-[10px]">
              Contatos Familiares Cadastrados
            </span>
            {emergencyContacts.length === 0 ? (
              <p className="text-slate-500 italic">Nenhum contato familiar cadastrado nos Ajustes.</p>
            ) : (
              <div className="space-y-2">
                {emergencyContacts.map(c => (
                  <div
                    key={c.id}
                    className="p-3 rounded-2xl border border-slate-200 bg-slate-50 flex items-center justify-between"
                  >
                    <div>
                      <strong className="text-slate-900 block">{c.name} ({c.relationship})</strong>
                      <span className="text-slate-500 text-[11px]">{c.phone}</span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <a
                        href={`tel:${c.phone}`}
                        onClick={e=>{e.preventDefault();try{void openSosLink('tel:'+normalizeContactPhone(c.phone)).catch(err=>setActionError(err.message));}catch(err){setActionError((err as Error).message);}}}
                        className="p-2 rounded-xl bg-slate-200 text-slate-800 hover:bg-slate-300 transition-colors"
                        title="Ligar" aria-label={`Ligar para ${c.name}`}
                      >
                        <Phone className="w-3.5 h-3.5" />
                      </a>
                      <button
                        onClick={() => handleShareLocationWhatsApp(c.phone)}
                        disabled={!canShare}
                        className="p-2 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
                        title="Enviar localização no WhatsApp" aria-label={`Enviar localização para ${c.name} no WhatsApp`}
                      >
                        <Share2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {actionError&&<p role="alert" className="text-rose-700">{actionError}</p>}
          {/* Direct Copy Location Link */}
          <div className="pt-2 border-t border-slate-100 space-y-2">
            <button
              onClick={handleCopyCoords}
              disabled={!canShare}
              className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center justify-center gap-2 transition-colors"
            >
              {copiedLink ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              <span>{copiedLink ? 'Mensagem e link do mapa copiados!' : 'Copiar Localização para Enviar'}</span>
            </button>
          </div>

          <button onClick={()=>void handleShareLocationWhatsApp()} disabled={!canShare} className="w-full p-3 bg-emerald-700 text-white rounded-xl font-bold">Abrir SOS no WhatsApp</button>
          <p className="text-xs text-slate-600">O app abre o discador ou a mensagem. Você confirma a ligação ou o envio no aplicativo escolhido.</p>
          <p className="text-[10px] text-slate-400 text-center leading-relaxed">
            O SOS é um recurso auxiliar de conveniência e não substitui os canais oficiais de socorro das concessionárias ou autoridades públicas.
          </p>
        </div>
      </div>
    </div>
  );
};

