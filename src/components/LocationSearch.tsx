import React, { useEffect, useRef, useState } from 'react';
import { fuelApi } from '../services/fuelApi';
import { houseNumberNotFoundMessage,searchLocations } from '../services/locationSearch';
import { useAuth } from '../contexts/AuthContext';
import type { LocationSelection } from '../types/itinerary';
import {isStreetOnlyReference,streetQueryForManualPin} from '../services/manualAddressPin';
import {ManualAddressMapPicker} from './ManualAddressMapPicker';
import {rememberAddress,readAddressHistory} from '../services/addressMemory';

/** Wait after the last keystroke before searching by itself, so typing does not flood the API. */
export const AUTO_SUGGEST_DELAY_MS = 450;
export const AUTO_SUGGEST_MIN_CHARS = 3;

export function LocationSearch({ label, value, onChange, bias, placeholder, allowManualPin=false, autoSuggest=false, suggestions=[], suggestionsTitle='Sugestões' }: { label: string; value: LocationSelection; onChange: (value: LocationSelection) => void; bias?: [number, number]; placeholder?: string; allowManualPin?:boolean;
  /** Search while the user types (debounced) instead of only on "Buscar". */
  autoSuggest?: boolean;
  /** Shown while the field is empty, so the user can pick without typing. */
  suggestions?: LocationSelection[]; suggestionsTitle?: string }) {
  const { user } = useAuth();
  const [results, setResults] = useState<LocationSelection[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [showManualMap,setShowManualMap]=useState(false);
  const [manualReference,setManualReference]=useState<LocationSelection|null>(null);
  const openStreetMap=(reference?:LocationSelection)=>{setManualReference(reference??null);setShowManualMap(true);};
  const selectPlace = (place: LocationSelection) => {
    rememberAddress(place,value.name);
    generation.current++; setResults([]); setError('');setShowManualMap(false); onChange(place);
  };
  const myPlaces = async () => {
    const current = ++generation.current;
    setBusy(true); setError('');
    try {
      const found = await fuelApi<{ results: LocationSelection[] }>('/me/addresses');
      if (current === generation.current) { setResults(found.results); if (!found.results.length) setError('Nenhum local salvo ainda.'); }
    } catch (error) { if (current === generation.current) {const stored=readAddressHistory();setResults(stored);if(!stored.length)setError((error as Error).message);} }
    finally { if (current === generation.current) setBusy(false); }
  };
  const generation = useRef(0);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelTyping = () => { if (typingTimer.current) { clearTimeout(typingTimer.current); typingTimer.current = null; } };
  useEffect(() => cancelTyping, []);
  const search = async (query = value.name) => {
    cancelTyping();
    const current = ++generation.current;
    setBusy(true); setError(''); setResults([]);
    try {
      const result = await searchLocations(query,bias);
      if (current !== generation.current) return;
      setResults(result.results.length?result.results:result.streetResults);
      if (!result.results.length&&!result.streetResults.length) setError(result.unmatchedHouseNumber?houseNumberNotFoundMessage(result.unmatchedHouseNumber)
        :'Nenhum local encontrado. Inclua a cidade ou o endereço.');
      else if (result.unavailable) setError('Sem conexão com o RUAVO; exibindo endereços guardados.');
    } catch (error) { if (current === generation.current) setError((error as Error).message); }
    finally { if (current === generation.current) setBusy(false); }
  };
  return <div className="space-y-2"><label className="block text-xs font-bold text-slate-700">{label}<div className="flex gap-2 mt-1"><input aria-label={label} value={value.name} placeholder={placeholder || 'Cidade, endereço ou estabelecimento'} maxLength={150} onChange={e => { generation.current++; cancelTyping(); setBusy(false); setResults([]); setError('');setShowManualMap(false); onChange({ name: e.target.value });
      if (autoSuggest && e.target.value.trim().length >= AUTO_SUGGEST_MIN_CHARS) { const typed = e.target.value; typingTimer.current = setTimeout(() => { typingTimer.current = null; void search(typed); }, AUTO_SUGGEST_DELAY_MS); } }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void search(); } }} className="border border-slate-200 rounded-xl p-3 text-sm w-full min-w-0" /><button type="button" disabled={busy || value.name.trim().length < 3} onClick={() => void search()} aria-label={`Buscar ${label.toLowerCase()}`} className="border rounded-xl px-3 text-xs font-bold text-emerald-700 disabled:opacity-50">{busy ? '...' : 'Buscar'}</button></div></label>
    {user && <button type="button" onClick={() => void myPlaces()} className="text-xs text-blue-700 underline">Meus locais salvos</button>}
    {value.coords && <p className="text-[11px] text-emerald-700">✓ Localização definida {value.sourceUrl && <a href={value.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline ml-1">Ver no mapa</a>}</p>}
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
    {!value.name.trim() && !value.coords && !results.length && suggestions.length > 0 && <div role="group" aria-label={suggestionsTitle} className="border rounded-xl overflow-hidden bg-white">
      <p className="text-[11px] font-bold text-slate-500 px-3 pt-2">{suggestionsTitle}</p>
      {suggestions.map(place => <button key={place.id ?? `${place.name}:${place.coords}`} type="button" onClick={() => selectPlace(place)}
        className="block text-left w-full p-3 border-b last:border-0 hover:bg-emerald-50 text-xs"><strong className="block">{place.name}</strong>{place.address && <span className="text-slate-500">{place.address}</span>}</button>)}
    </div>}
    {allowManualPin&&!value.coords&&streetQueryForManualPin(value.name)&&<button type="button" onClick={()=>openStreetMap()}
      className="w-full rounded-xl border border-blue-500 px-3 py-2 text-sm font-bold text-blue-800">
      Marcar endereço no mapa (sem número ou não encontrado)
    </button>}
    {showManualMap&&<ManualAddressMapPicker query={value.name} bias={bias} reference={manualReference??undefined}
      onCancel={()=>setShowManualMap(false)} onConfirm={selectPlace}/>}
    {results.length > 0 && <div className="border rounded-xl overflow-hidden bg-white">{results.map(result => <button key={result.id??`${result.name}:${result.coords}`} type="button" onClick={() => isStreetOnlyReference(result)?openStreetMap(result):selectPlace(result)} className="block text-left w-full p-3 border-b last:border-0 hover:bg-emerald-50 text-xs"><strong className="block">{result.name}</strong><span className="text-slate-500">{result.address}</span>{isStreetOnlyReference(result)&&<span className="block text-blue-700 mt-1 font-semibold">Selecionar ponto nesta rua</span>}</button>)}<p className="text-[10px] p-2 text-slate-500">Base de endereços do RUAVO · dados públicos © OpenStreetMap e fontes dos locais</p></div>}
  </div>;
}
