import React, { useEffect, useRef, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { fuelApi } from '../../services/fuelApi';
import { PLACE_KINDS, TOURISM_PURPOSES, isTouristPlace, type Municipality, type Place, type PageResult, type PriceHistory } from '../../types/admin';
import { isLodgingKind } from '../../types/lodgingRates';
import { LodgingRate } from '../LodgingRate';
import { PriceEditor } from '../PriceEditor';
import { actionButtonClass, buttonClass, inputClass, Pager, History, AdminDialog, ConfirmAction, primaryButtonClass, secondaryButtonClass, dangerButtonClass, darkButtonClass, badgeClass } from './shared';
import { ManualPlaceForm } from './ManualPlaceForm';
import { QuickPlaceForm } from './QuickPlaceForm';
import { TollTariffEditor } from './TollTariffEditor';
import { RegionalPlaceSearch } from './RegionalPlaceSearch';
import { TourismPurposeSelect } from './TourismPurposeSelect';
import { TouristArrivalFields, TravelSupportImport, arrivalBody, arrivalDraft } from './TouristArrivalFields';

const groups = [['general', 'Estabelecimentos e serviços'], ['tourist', 'Pontos turísticos'],
  ['police', 'Delegacias e postos policiais']] as const;
const placeKindsByLabel = [...PLACE_KINDS].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));

export function PlacesManager({ onChange }: { onChange: () => void }) {
  const [result, setResult] = useState<PageResult<Place>>({ items: [], total: 0, page: 1, pageSize: 20 });
  const [q, setQ] = useState(''), [kind, setKind] = useState(''), [reference, setReference] = useState('');
  const [city, setCity] = useState<Municipality | null>(null);
  const [purpose, setPurpose] = useState(''), [referencePurpose, setReferencePurpose] = useState('');
  const [selected, setSelected] = useState<Place | null>(null), [remove, setRemove] = useState<Place | null>(null);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'quick' | 'manual' | 'osm'>('manual');
  const [group, setGroup] = useState<(typeof groups)[number][0]>('general');
  const touristOnly = group === 'tourist', policeOnly = group === 'police';
  const kinds = placeKindsByLabel.filter(option => policeOnly ? option.id === 'police' :
    !touristOnly || isTouristPlace(option.id));
  const latestLoad = useRef(0);
  const load = async (page = 1) => {
    const request = ++latestLoad.current;
    const params = new URLSearchParams({ page: String(page), q, kind: policeOnly ? 'police' : kind,
      group: touristOnly ? 'tourist' : '', purpose: touristOnly ? purpose : '' });
    if (city) params.set('municipality', String(city.code));
    const next = await fuelApi<PageResult<Place>>(`/admin/places?${params}`);
    if (request === latestLoad.current) setResult(next);
  };
  useEffect(() => { load(1).catch(error => setError(error.message)); }, [group, city, purpose]);
  // Cadastros feitos fora desta tela (ex.: fila do "Achar locais") não passam
  // pelo act(), então a contagem ficava velha. Recarrega a página atual ao
  // receber o evento e, como garantia, a cada 30s com a aba visível.
  const loadRef = useRef(load); loadRef.current = load;
  const pageRef = useRef(result.page); pageRef.current = result.page;
  useEffect(() => {
    const refresh = () => { if (!document.hidden) loadRef.current(pageRef.current).catch(() => {}); };
    window.addEventListener('ruavo:places-changed', refresh);
    const timer = window.setInterval(refresh, 30000);
    return () => { window.removeEventListener('ruavo:places-changed', refresh); window.clearInterval(timer); };
  }, []);
  const act = async <T,>(path: string, body: unknown, method = 'POST'): Promise<T> => {
    setBusy(true); setError('');
    try {
      const value = await fuelApi<T>(path, { method, body: JSON.stringify(body) });
      await load(result.page).catch(error => setError(error.message));
      onChange();
      return value;
    }
    catch (error) { setError((error as Error).message); throw error; } finally { setBusy(false); }
  };
  const savePlace = async (body: unknown) => {
    setMessage('');
    const place = await act<Place>('/admin/places', body);
    setSelected(place);
    setMessage(place.kind === 'police' ? 'Unidade policial cadastrada e disponível para o SOS.' : 'Local cadastrado e publicado no mapa.');
  };
  return <div className="space-y-5"><h2 className="text-xl font-bold">Cadastro de locais</h2>
    <p className="text-sm text-slate-500">{policeOnly ? 'O SOS consulta as unidades ativas com atendimento ao público.' : 'Gerencie estabelecimentos e atrações turísticas que aparecem no mapa e podem entrar nos roteiros.'}</p>
    <nav aria-label="Tipos de cadastro" className="flex flex-wrap gap-2">{groups.map(([id,label]) => <button key={id} type="button" aria-pressed={group === id} disabled={busy} onClick={() => {
      if (group === id) return;
      latestLoad.current++;
      setResult({ items: [], total: 0, page: 1, pageSize: 20 });
      setGroup(id); setQ(''); setKind(''); setReference(''); setPurpose(''); setReferencePurpose('');
      setSelected(null); setError(''); setMessage(''); setMode('manual');
    }} className={group === id ? primaryButtonClass : secondaryButtonClass}>{label}</button>)}</nav>
    {error && <p role="alert" className="bg-rose-50 text-rose-700 p-3 rounded-xl text-sm">{error}</p>}{message && !selected && <p role="status" className="bg-emerald-50 text-emerald-800 p-3 rounded-xl text-sm">{message}</p>}
    <RegionalPlaceSearch city={city} onCityChange={next => {
      latestLoad.current++;
      setCity(next); setQ(''); setError('');
    }} onAddPlace={savePlace} busy={busy} showDiscovery={group === 'general'} />
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} aria-pressed={mode === 'quick'} onClick={() => setMode('quick')}
        className={mode === 'quick' ? darkButtonClass : secondaryButtonClass}>Adicionar estabelecimento</button>
      <button type="button" disabled={busy} aria-pressed={mode === 'manual'} onClick={() => setMode('manual')}
        className={mode === 'manual' ? darkButtonClass : secondaryButtonClass}>Cadastro manual</button>
      <button type="button" disabled={busy} aria-pressed={mode === 'osm'} onClick={() => setMode('osm')}
        className={mode === 'osm' ? darkButtonClass : secondaryButtonClass}>Importar do OpenStreetMap</button>
    </div>
    {mode === 'quick' && <QuickPlaceForm key={group} kinds={kinds} busy={busy} onSave={savePlace} />}
    {mode === 'manual' && <ManualPlaceForm key={group} kinds={kinds}
      initialKind={policeOnly ? 'police' : touristOnly ? 'waterfall' : 'fuel'}
      municipality={touristOnly ? city ?? undefined : undefined}
      heading={policeOnly ? 'Cadastrar unidade policial' : touristOnly ? 'Cadastrar ponto turístico' : 'Cadastrar local'}
      busy={busy} onSave={savePlace} />}
    {mode === 'osm' && <form className="bg-white rounded-2xl border p-5 space-y-3" onSubmit={async event => {
      event.preventDefault();
      try {
        const place = await act<Place>('/admin/places', { reference, expectedKind: policeOnly ? 'police' : undefined, tourismPurpose: referencePurpose });
        setReference(''); setReferencePurpose(''); setSelected(place);
        setMessage(place.kind === 'police' ? 'Unidade policial cadastrada e disponível para o SOS.' : 'Estabelecimento verificado no mapa e cadastrado.');
      } catch {}
    }}>
      <h3 className="font-bold">{policeOnly ? 'Importar unidade policial do OpenStreetMap' : 'Adicionar local real do OpenStreetMap'}</h3><label className="block text-xs font-semibold">{policeOnly ? 'Link da unidade policial no OpenStreetMap' : 'Link do estabelecimento no OpenStreetMap'}<input required value={reference} maxLength={300} onChange={e => setReference(e.target.value)} placeholder="https://www.openstreetmap.org/node/..." className={`${inputClass} mt-1`} /></label>
      {touristOnly && <TourismPurposeSelect value={referencePurpose} onChange={setReferencePurpose} disabled={busy} />}
      <p className="text-xs text-slate-500">Abra o ponto no <a href="https://www.openstreetmap.org" target="_blank" rel="noopener noreferrer" className="underline text-emerald-700">OpenStreetMap</a> e copie seu link. O cadastro verifica a existência e a localização.</p><button disabled={busy} className={primaryButtonClass}>Verificar e cadastrar</button>
    </form>}
    <form className="flex flex-wrap gap-3" onSubmit={event => { event.preventDefault(); load().catch(error => setError(error.message)); }}><input aria-label={policeOnly ? 'Buscar unidades policiais' : 'Buscar estabelecimentos'} value={q} onChange={e => setQ(e.target.value)} maxLength={100} placeholder="Buscar nome ou endereço" className={`${inputClass} flex-1 min-w-48`} />{!policeOnly && <select aria-label="Categoria do estabelecimento" value={kind} onChange={e => setKind(e.target.value)} className="border rounded-xl px-3 py-2.5 text-sm"><option value="">Todas as categorias</option>{kinds.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}</select>}<button className={secondaryButtonClass}>Buscar</button></form>
    {touristOnly && <TourismPurposeSelect value={purpose} onChange={setPurpose} filter disabled={busy} />}
    <div className="bg-white rounded-2xl border overflow-x-auto">
      <table className="w-full text-sm text-left">
        <thead className="bg-slate-50"><tr><th className="p-4">Estabelecimento</th><th className="p-4">Categoria</th><th className="p-4">Estado</th><th className="p-4">Ações</th></tr></thead>
        <tbody>{result.items.map(place => <tr key={place.id} className="border-t">
          <td className="p-4"><strong>{place.name}</strong><p className="text-xs text-slate-500">{place.address || 'Endereço não informado'}</p></td>
          <td className="p-4">{PLACE_KINDS.find(k => k.id === place.kind)?.label}
            {place.tourismPurpose && <p className="text-xs text-slate-500">{TOURISM_PURPOSES.find(item => item.id === place.tourismPurpose)?.label}</p>}
          </td>
          <td className="p-4"><span className={`${badgeClass} whitespace-nowrap ${place.active ? 'bg-green-50 text-green-700' : 'bg-slate-100 text-slate-600'}`}><span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${place.active ? 'bg-green-500' : 'bg-slate-400'}`} />{place.active ? 'Ativo' : 'Excluído do mapa'}</span></td>
          <td className="p-4">
            <div className="flex items-center gap-2 whitespace-nowrap">
              <button type="button" disabled={busy} onClick={() => { setMessage(''); setSelected(place); }}
                className={secondaryButtonClass}>
                <Pencil size={16} aria-hidden="true" /> Editar
              </button>
              {place.active && <button type="button" disabled={busy} onClick={() => setRemove(place)}
                className={dangerButtonClass}>
                <Trash2 size={16} aria-hidden="true" /> Excluir
              </button>}
            </div>
          </td>
        </tr>)}</tbody>
      </table>
      {!result.items.length && <p className="p-4 text-sm text-slate-500">Nenhum cadastro encontrado.</p>}
    </div>
    <Pager result={result} onPage={page => load(page).catch(error => setError(error.message))} />
    {selected && <PlaceEditor key={selected.id} place={selected} busy={busy} notice={message} onChange={onChange} onClose={() => setSelected(null)} onSave={async body => { setMessage(''); const updated = await act<Place>(`/admin/places/${encodeURIComponent(selected.id)}`, body, 'PATCH'); setSelected(updated); if (updated.kind !== (body as { kind: Place['kind'] }).kind) throw new Error('Os demais dados foram salvos, mas este servidor ainda não permite trocar a categoria.'); setMessage('Cadastro atualizado.'); }} onPrice={async (prices, observedAt) => { await act(`/admin/stations/${encodeURIComponent(selected.id)}/prices`, { prices, observedAt, confirmed: true }); setMessage('Preços atualizados; o histórico anterior foi preservado.'); }} />}
    {remove && <ConfirmAction title={remove.kind === 'police' ? 'Excluir unidade policial' : 'Excluir estabelecimento'}
      description={remove.kind === 'police'
        ? `Retirar o cadastro de ${remove.name} do mapa e do SOS? Você poderá reativá-lo depois.`
        : `Excluir ${remove.name} do mapa? Os preços e o histórico serão preservados. O cadastro poderá ser reativado depois.`}
      onClose={() => setRemove(null)} action={async () => { await act(`/admin/places/${encodeURIComponent(remove.id)}`, { confirmed: true }, 'DELETE'); if (selected?.id === remove.id) setSelected(null); setMessage(remove.kind === 'police' ? 'Cadastro policial desativado.' : 'Estabelecimento excluído do mapa.'); }} />}
  </div>;
}
function PlaceEditor({ place, busy, notice, onSave, onPrice, onClose, onChange }: { place: Place; busy: boolean; notice: string; onSave: (body: unknown) => Promise<void>; onPrice: (prices: any[], date: string) => Promise<void>; onClose: () => void; onChange: () => void }) {
  const [draft, setDraft] = useState({ name: place.name, kind: place.kind, address: place.address, description: place.description, phone: place.phone, website: place.website, openingHours: place.openingHours || '', tourismPurpose: String(place.tourismPurpose ?? ''), active: place.active, hoursVerified: false });
  const [history, setHistory] = useState<PriceHistory[]>([]), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [lat, setLat] = useState(String(place.lat)), [lng, setLng] = useState(String(place.lng));
  const [arrival, setArrival] = useState(() => arrivalDraft(place));
  const loadHistory = () => fuelApi<{ items: PriceHistory[] }>(`/admin/places/${encodeURIComponent(place.id)}/history`).then(result => setHistory(result.items)).catch(error => setError(error.message));
  useEffect(() => { if (place.kind === 'fuel') loadHistory(); }, [place.id, place.kind]);
  return <AdminDialog title={`Editar ${place.name}`} wide busy={busy} onClose={onClose}>
    <section aria-label={`Editar ${place.name}`}>
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b bg-white p-4 sm:px-5">
        <h3 className="text-lg font-bold">{place.name}</h3>
        <button type="button" autoFocus disabled={busy} className={actionButtonClass} onClick={onClose}>Fechar edição</button>
      </header>
      <div className="space-y-4 p-4 sm:p-5">
    <p className="text-xs text-slate-500">{PLACE_KINDS.find(kind => kind.id === place.kind)?.label}</p><a href={place.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-emerald-700 underline">Ver referência e localização no mapa</a>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}{(message || notice) && <p role="status" className="text-sm text-emerald-700">{message || notice}</p>}
    <form className="space-y-3" onSubmit={async event => { event.preventDefault(); setError(''); setMessage(''); try { if (!lat.trim() || !lng.trim()) throw new Error('Informe a localização do local.'); await onSave({ ...draft, tourismPurpose: isTouristPlace(draft.kind) ? draft.tourismPurpose : '', ...(isTouristPlace(draft.kind) ? arrivalBody(arrival) : {}), lat: Number(lat.replace(',', '.')), lng: Number(lng.replace(',', '.')) }); setMessage('Dados salvos.'); } catch (error) { setError((error as Error).message); } }}>
      <label className="block text-xs font-semibold">Categoria do local<select aria-label="Categoria do local" value={draft.kind} disabled={busy} onChange={event => setDraft(value => ({ ...value, kind: event.target.value as Place['kind'] }))} className={`${inputClass} mt-1`}>{placeKindsByLabel.map(option => <option key={option.id} value={option.id}>{option.icon} {option.label}</option>)}</select></label>
      {isTouristPlace(draft.kind) && <TourismPurposeSelect value={draft.tourismPurpose}
        onChange={tourismPurpose => setDraft(value => ({ ...value, tourismPurpose }))} disabled={busy} />}
      <div className="grid md:grid-cols-2 gap-3">{([['name', 'Nome', 150], ['address', 'Endereço', 250], ['phone', 'Telefone do estabelecimento', 50], ['website', 'Site', 300], ['openingHours', 'Horário de funcionamento', 200]] as const).map(([key, label, max]) => <label key={key} className="block text-xs font-semibold">{label}<input required={key === 'name'} maxLength={max} value={draft[key]} onChange={e => setDraft(value => ({ ...value, [key]: e.target.value }))} className={`${inputClass} mt-1`} /></label>)}</div>
      <label className="block text-xs font-semibold">Descrição<textarea maxLength={1000} value={draft.description} onChange={e => setDraft(value => ({ ...value, description: e.target.value }))} className={`${inputClass} mt-1`} /></label>
      <div className="grid md:grid-cols-2 gap-3"><label className="text-xs font-semibold">Latitude do cadastro<input required inputMode="decimal" value={lat} onChange={event => setLat(event.target.value)} className={`${inputClass} mt-1`} /></label><label className="text-xs font-semibold">Longitude do cadastro<input required inputMode="decimal" value={lng} onChange={event => setLng(event.target.value)} className={`${inputClass} mt-1`} /></label></div>
      {isTouristPlace(draft.kind) && <TouristArrivalFields value={arrival} onChange={setArrival} disabled={busy} />}
      <label className="flex gap-2 text-xs"><input type="checkbox" checked={draft.active} onChange={e => setDraft(value => ({ ...value, active: e.target.checked }))} />{draft.kind === 'police' ? 'Cadastro ativo no mapa e no SOS' : 'Cadastro ativo no mapa'}</label><label className="flex gap-2 text-xs"><input type="checkbox" checked={draft.hoursVerified} onChange={e => setDraft(value => ({ ...value, hoursVerified: e.target.checked }))} />Confirmei o horário diretamente com o estabelecimento</label><button disabled={busy} className={primaryButtonClass}>Salvar cadastro</button>
    </form>
    {place.kind === 'fuel' && <><History items={history} />{place.active && <details className="border-t pt-4"><summary className="cursor-pointer font-bold text-sm">Atualizar ou corrigir preços</summary><div className="mt-3"><PriceEditor busy={busy} onSubmit={async (prices, date) => { await onPrice(prices, date); await loadHistory(); setMessage('Preços publicados.'); }} /></div></details>}</>}
    {place.kind === 'toll' && place.active && <TollTariffEditor placeId={place.id} onChange={onChange} />}
    {isLodgingKind(place.kind) && place.active && <LodgingRate placeId={place.id} admin />}
    {isTouristPlace(place.kind) && place.active && <TravelSupportImport placeId={place.id} />}
      </div>
    </section>
  </AdminDialog>;
}
