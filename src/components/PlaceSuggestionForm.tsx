import React, { useRef, useState } from 'react';
import { LocateFixed, MapPinPlus } from 'lucide-react';
import { getCurrentDeviceLocation } from '../services/locationService';
import { fuelApi } from '../services/fuelApi';
import { PLACE_KINDS } from '../types/admin';

export function PlaceSuggestionForm({ initiallyOpen = false }: { initiallyOpen?: boolean } = {}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('');
  const [address, setAddress] = useState('');
  const [coords, setCoords] = useState<[number, number] | null>(null);
  const [locating, setLocating] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const submission = useRef<{ id: string; draft: string } | null>(null);

  const locate = async () => {
    setLocating(true);
    setError('');
    try {
      const position = await getCurrentDeviceLocation();
      setCoords(position.coords);
    } catch (error) { setError((error as Error).message); }
    finally { setLocating(false); }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending || locating) return;
    const fields = { name: name.trim(), kind, address: address.trim(), coords };
    const draft = JSON.stringify(fields);
    if (submission.current?.draft !== draft) submission.current = { id: crypto.randomUUID(), draft };
    setSending(true);
    setError('');
    setMessage('');
    try {
      const result = await fuelApi<{ message: string }>('/place-suggestions', {
        method: 'POST', body: JSON.stringify({ ...fields, submissionId: submission.current.id })
      });
      setMessage(result.message);
      setName(''); setKind(''); setAddress(''); setCoords(null);
      submission.current = null;
      setOpen(false);
    } catch (error) { setError((error as Error).message); }
    finally { setSending(false); }
  };

  const inputClass = 'mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-base';
  return <section className="rounded-2xl border border-slate-200 bg-white p-4">
    <button type="button" aria-expanded={open} aria-controls="place-suggestion-form" disabled={sending || locating}
      onClick={() => { setOpen(value => !value); setMessage(''); setError(''); }}
      className="flex min-h-11 w-full items-center gap-2 text-left text-sm font-bold text-blue-800">
      <MapPinPlus size={19} aria-hidden="true" /> Sugerir estabelecimento
    </button>
    {message && <p className="mt-2 text-sm text-emerald-800" role="status">{message}</p>}
    {open && <form id="place-suggestion-form" onSubmit={submit} className="mt-3 space-y-3">
      <fieldset disabled={sending} className="space-y-3">
        <label className="block text-xs font-semibold">Nome do estabelecimento
          <input value={name} onChange={event => setName(event.target.value)} required minLength={2} maxLength={150} className={inputClass} />
        </label>
        <label className="block text-xs font-semibold">Categoria
          <select value={kind} onChange={event => setKind(event.target.value)} required className={inputClass}>
            <option value="">Selecione a categoria</option>
            {PLACE_KINDS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="block text-xs font-semibold">Endereço ou cidade
          <input value={address} onChange={event => setAddress(event.target.value)} required={!coords} maxLength={250}
            placeholder="Rua, número, cidade e UF" className={inputClass} />
        </label>
        <div className="flex flex-wrap items-center gap-x-3 text-sm">
          <button type="button" onClick={() => void locate()} disabled={locating}
            className="flex min-h-11 items-center gap-2 font-semibold text-blue-700">
            <LocateFixed size={17} aria-hidden="true" /> {locating ? 'Localizando…' : 'Usar minha localização'}
          </button>
          {coords && <button type="button" className="min-h-11 text-slate-600 underline" onClick={() => setCoords(null)}>Remover localização</button>}
        </div>
        <p className="text-xs text-slate-600">{coords ? 'Localização do GPS incluída na sugestão.' : 'Use o GPS se estiver no estabelecimento.'}</p>
      </fieldset>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <button disabled={sending || locating} className="min-h-11 w-full rounded-xl bg-blue-600 px-4 text-sm font-bold text-white disabled:opacity-50">
        {sending ? 'Enviando…' : 'Enviar sugestão'}
      </button>
    </form>}
  </section>;
}
