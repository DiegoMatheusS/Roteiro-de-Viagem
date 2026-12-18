import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Luggage, Plus, Star, Trash2 } from 'lucide-react';
import { fuelApi } from '../../services/fuelApi';
import type { PageResult, Place } from '../../types/admin';
import { VACATION_ROUTE_ICONS, type VacationRoute, type VacationRouteRating } from '../../types/vacationRoutes';
import { badgeClass, dangerButtonClass, inputClass, primaryButtonClass, secondaryButtonClass } from './shared';

interface StopDraft {
  id?: string; placeId?: string; name: string; address: string; lat: string; lng: string; stayMinutes: string;
}
interface RouteDraft {
  id?: string; title: string; description: string; state: string; icon: string;
  published: boolean; sortOrder: string; stops: StopDraft[];
}
const emptyDraft = (): RouteDraft => ({ title: '', description: '', state: '', icon: 'luggage',
  published: true, sortOrder: '0', stops: [] });
const toDraft = (route: VacationRoute): RouteDraft => ({ id: route.id, title: route.title,
  description: route.description, state: route.state, icon: route.icon, published: route.published,
  sortOrder: String(route.sortOrder),
  stops: route.stops.map(stop => ({ id: stop.id, placeId: stop.placeId, name: stop.name, address: stop.address,
    lat: String(stop.lat), lng: String(stop.lng), stayMinutes: String(stop.stayMinutes) })) });

/** Cadastro das rotas prontas "Para passear nas férias" do Explorar. */
export function VacationRoutesManager({ onChange }: { onChange?: () => void }) {
  const [routes, setRoutes] = useState<VacationRoute[]>([]);
  const [draft, setDraft] = useState<RouteDraft | null>(null);
  const [ratings, setRatings] = useState<Record<string, VacationRouteRating[]>>({});
  const [placeQuery, setPlaceQuery] = useState('');
  const [placeResults, setPlaceResults] = useState<Place[]>([]);
  const [manual, setManual] = useState({ name: '', address: '', lat: '', lng: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = () => fuelApi<{ items: VacationRoute[] }>('/admin/vacation-routes')
    .then(result => setRoutes(result.items)).catch(err => setError(err.message));
  useEffect(() => { void load(); }, []);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try { await fn(); await load(); onChange?.(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  const save = () => {
    if (!draft) return;
    const body = { title: draft.title, description: draft.description, state: draft.state,
      icon: draft.icon, published: draft.published, sortOrder: Number(draft.sortOrder) || 0,
      // O código da parada vai junto para o servidor mantê-lo na edição.
      stops: draft.stops.map(stop => ({ ...(stop.id ? { id: stop.id } : {}), ...(stop.placeId ? { placeId: stop.placeId } : {}),
        name: stop.name, address: stop.address, lat: Number(stop.lat), lng: Number(stop.lng),
        stayMinutes: Number(stop.stayMinutes) || 0 })) };
    void act(async () => {
      await fuelApi(draft.id ? `/admin/vacation-routes/${encodeURIComponent(draft.id)}` : '/admin/vacation-routes',
        { method: draft.id ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      setDraft(null); setNotice('Rota de férias salva.');
    });
  };
  const remove = (route: VacationRoute) => {
    if (!window.confirm(`Apagar a rota “${route.title}”? Ela some do aplicativo.`)) return;
    void act(async () => {
      await fuelApi(`/admin/vacation-routes/${encodeURIComponent(route.id)}`,
        { method: 'DELETE', body: JSON.stringify({ confirmed: true }) });
      if (draft?.id === route.id) setDraft(null);
      setNotice('Rota apagada.');
    });
  };
  const searchPlaces = () => {
    const q = placeQuery.trim();
    if (q.length < 2) return;
    fuelApi<PageResult<Place>>(`/admin/places?q=${encodeURIComponent(q)}`)
      .then(result => setPlaceResults(result.items)).catch(err => setError(err.message));
  };
  const addStop = (stop: StopDraft) => setDraft(current => current && { ...current, stops: [...current.stops, stop] });
  const moveStop = (index: number, delta: number) => setDraft(current => {
    if (!current) return current;
    const stops = [...current.stops];
    const target = index + delta;
    if (target < 0 || target >= stops.length) return current;
    [stops[index], stops[target]] = [stops[target], stops[index]];
    return { ...current, stops };
  });
  const loadRatings = (route: VacationRoute) =>
    fuelApi<{ items: VacationRouteRating[] }>(`/admin/vacation-routes/${encodeURIComponent(route.id)}/ratings`)
      .then(result => setRatings(current => ({ ...current, [route.id]: result.items })))
      .catch(err => setError(err.message));
  const removeComment = (route: VacationRoute, rating: VacationRouteRating) =>
    void act(async () => {
      await fuelApi(`/admin/vacation-routes/${encodeURIComponent(route.id)}/ratings/${encodeURIComponent(rating.userId)}/remove-comment`,
        { method: 'POST', body: JSON.stringify({}) });
      await loadRatings(route);
      setNotice('Comentário apagado. A estrela continua contando.');
    });

  return <section className="space-y-5" aria-label="Rotas de férias">
    <div className="flex flex-wrap items-center gap-3">
      <p className="mr-auto text-sm text-slate-500">Trajetos prontos com paradas que aparecem em
        Explorar → “Para passear nas férias”.</p>
      <button type="button" className={primaryButtonClass} disabled={busy}
        onClick={() => { setDraft(emptyDraft()); setPlaceResults([]); }}>
        <Plus size={16} aria-hidden="true" />Nova rota de férias</button>
    </div>
    {error && <p role="alert" className="bg-rose-50 text-rose-700 p-3 rounded-xl text-sm">{error}</p>}
    {notice && <p role="status" className="bg-emerald-50 text-emerald-800 p-3 rounded-xl text-sm">{notice}</p>}

    {draft && <form className="space-y-4 rounded-2xl border bg-white p-4 sm:p-5"
      onSubmit={event => { event.preventDefault(); save(); }}>
      <h2 className="font-bold">{draft.id ? 'Editar rota de férias' : 'Nova rota de férias'}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-semibold">Título
          <input className={inputClass} value={draft.title} required maxLength={120}
            placeholder="Ex.: Estrada Real"
            onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label className="text-sm font-semibold">Estado
          <input className={inputClass} value={draft.state} maxLength={30} placeholder="Ex.: MG"
            onChange={event => setDraft({ ...draft, state: event.target.value })} /></label>
        <label className="text-sm font-semibold sm:col-span-2">Descrição curta
          <textarea className={inputClass} value={draft.description} maxLength={600} rows={2}
            placeholder="O que a pessoa vai ver nesse trajeto"
            onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
        <label className="text-sm font-semibold">Ícone
          <select className={inputClass} value={draft.icon}
            onChange={event => setDraft({ ...draft, icon: event.target.value })}>
            {VACATION_ROUTE_ICONS.map(icon => <option key={icon.id} value={icon.id}>{icon.label}</option>)}
          </select></label>
        <label className="text-sm font-semibold">Ordem na lista
          <input className={inputClass} type="number" min={0} max={9999} value={draft.sortOrder}
            onChange={event => setDraft({ ...draft, sortOrder: event.target.value })} /></label>
      </div>
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input type="checkbox" checked={draft.published}
          onChange={event => setDraft({ ...draft, published: event.target.checked })} />
        Publicada no aplicativo</label>

      <div className="space-y-2">
        <h3 className="text-sm font-bold">Paradas, na ordem da viagem ({draft.stops.length})</h3>
        {draft.stops.map((stop, index) => <div key={index}
          className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm">
          <span className="font-bold text-slate-400">{index + 1}.</span>
          <span className="mr-auto min-w-0"><strong className="block truncate">{stop.name}</strong>
            <small className="text-slate-500">{stop.placeId ? 'Lugar cadastrado' : `${stop.lat}, ${stop.lng}`}
              {stop.address ? ` · ${stop.address}` : ''}</small></span>
          <label className="text-xs font-semibold text-slate-500">Parada (min)
            <input className={`${inputClass} w-24`} type="number" min={0} max={1440} value={stop.stayMinutes}
              onChange={event => setDraft({ ...draft, stops: draft.stops.map((item, i) =>
                i === index ? { ...item, stayMinutes: event.target.value } : item) })} /></label>
          <button type="button" className={secondaryButtonClass} aria-label={`Subir parada ${stop.name}`}
            disabled={index === 0} onClick={() => moveStop(index, -1)}><ArrowUp size={15} /></button>
          <button type="button" className={secondaryButtonClass} aria-label={`Descer parada ${stop.name}`}
            disabled={index === draft.stops.length - 1} onClick={() => moveStop(index, 1)}><ArrowDown size={15} /></button>
          <button type="button" className={dangerButtonClass} aria-label={`Remover parada ${stop.name}`}
            onClick={() => setDraft({ ...draft, stops: draft.stops.filter((_, i) => i !== index) })}>
            <Trash2 size={15} /></button>
        </div>)}
        {!draft.stops.length && <p className="text-sm text-slate-500">
          Adicione pelo menos 2 paradas: escolha um lugar já cadastrado ou informe cidade/coordenada.</p>}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2 rounded-xl bg-slate-50 p-3">
          <h3 className="text-sm font-bold">Adicionar lugar já cadastrado</h3>
          <div className="flex gap-2">
            <input className={inputClass} value={placeQuery} placeholder="Buscar lugar pelo nome"
              aria-label="Buscar lugar cadastrado"
              onChange={event => setPlaceQuery(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); searchPlaces(); } }} />
            <button type="button" className={secondaryButtonClass} onClick={searchPlaces}>Buscar</button>
          </div>
          {placeResults.map(place => <button key={place.id} type="button"
            className="flex w-full items-center gap-2 rounded-lg bg-white p-2 text-left text-sm hover:bg-blue-50"
            onClick={() => addStop({ placeId: place.id, name: place.name, address: place.address,
              lat: String(place.lat), lng: String(place.lng), stayMinutes: '0' })}>
            <Plus size={15} aria-hidden="true" /><span className="min-w-0">
              <strong className="block truncate">{place.name}</strong>
              <small className="text-slate-500">{place.address}</small></span></button>)}
        </div>
        <div className="space-y-2 rounded-xl bg-slate-50 p-3">
          <h3 className="text-sm font-bold">Adicionar cidade ou ponto por coordenada</h3>
          <input className={inputClass} value={manual.name} placeholder="Nome da parada (ex.: Maresias)"
            aria-label="Nome da parada manual"
            onChange={event => setManual({ ...manual, name: event.target.value })} />
          <input className={inputClass} value={manual.address} placeholder="Endereço ou cidade/UF"
            aria-label="Endereço da parada manual"
            onChange={event => setManual({ ...manual, address: event.target.value })} />
          <div className="flex gap-2">
            <input className={inputClass} value={manual.lat} placeholder="Latitude" inputMode="decimal"
              aria-label="Latitude da parada manual"
              onChange={event => setManual({ ...manual, lat: event.target.value })} />
            <input className={inputClass} value={manual.lng} placeholder="Longitude" inputMode="decimal"
              aria-label="Longitude da parada manual"
              onChange={event => setManual({ ...manual, lng: event.target.value })} />
          </div>
          <button type="button" className={secondaryButtonClass}
            disabled={!manual.name.trim() || !manual.lat || !manual.lng}
            onClick={() => { addStop({ ...manual, stayMinutes: '0' });
              setManual({ name: '', address: '', lat: '', lng: '' }); }}>
            <Plus size={15} aria-hidden="true" />Adicionar parada</button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButtonClass} disabled={busy || draft.stops.length < 2}>
          {busy ? 'Salvando…' : 'Salvar rota'}</button>
        <button type="button" className={secondaryButtonClass} disabled={busy}
          onClick={() => setDraft(null)}>Cancelar</button>
      </div>
    </form>}

    <div className="space-y-3">
      {routes.map(route => <article key={route.id} className="rounded-2xl border bg-white p-4">
        <div className="flex flex-wrap items-start gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
            <Luggage size={20} aria-hidden="true" /></span>
          <div className="mr-auto min-w-0">
            <h3 className="font-bold">{route.title}
              {route.state && <span className="ml-2 text-sm font-semibold text-slate-400">{route.state}</span>}</h3>
            <p className="text-sm text-slate-500">{route.description}</p>
            <p className="mt-1 text-xs text-slate-500">{route.stops.map(stop => stop.name).join(' → ')}</p>
            <p className="mt-1 flex items-center gap-1 text-xs font-semibold text-slate-600">
              <Star size={13} aria-hidden="true" className="text-amber-500" />
              {route.ratingCount ? `${route.ratingAverage?.toFixed(1)} · ${route.ratingCount} avaliação(ões)` : 'Sem avaliações ainda'}</p>
          </div>
          <span className={`${badgeClass} ${route.published ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
            {route.published ? 'Publicada' : 'Despublicada'}</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={secondaryButtonClass} disabled={busy}
            onClick={() => { setDraft(toDraft(route)); setPlaceResults([]); }}>Editar</button>
          <button type="button" className={secondaryButtonClass} disabled={busy}
            onClick={() => void loadRatings(route)}>Ver avaliações</button>
          <button type="button" className={dangerButtonClass} disabled={busy}
            onClick={() => remove(route)}>Apagar</button>
        </div>
        {ratings[route.id] && <div className="mt-3 space-y-2 border-t pt-3">
          {!ratings[route.id].length && <p className="text-sm text-slate-500">Nenhuma avaliação ainda.</p>}
          {ratings[route.id].map(rating => <div key={rating.userId}
            className="flex flex-wrap items-start gap-2 rounded-xl bg-slate-50 p-3 text-sm">
            <span className="mr-auto min-w-0">
              <strong>{rating.displayName}</strong>
              <span className="ml-2 inline-flex items-center gap-0.5 font-semibold text-amber-600">
                <Star size={13} aria-hidden="true" />{rating.rating}</span>
              {rating.commentRemoved
                ? <span className="block text-xs text-slate-400">Comentário apagado pela moderação.</span>
                : rating.comment && <span className="block text-slate-600">{rating.comment}</span>}
            </span>
            {rating.comment && !rating.commentRemoved &&
              <button type="button" className={dangerButtonClass} disabled={busy}
                onClick={() => removeComment(route, rating)}>Apagar comentário</button>}
          </div>)}
        </div>}
      </article>)}
      {!routes.length && <p className="rounded-2xl border bg-white p-4 text-sm text-slate-500">
        Nenhuma rota de férias cadastrada ainda.</p>}
    </div>
  </section>;
}
