import React, { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { fuelApi } from '../services/fuelApi';
import { nightlyRateLabel } from '../services/mapPriceLabels';
import type { LodgingRate as Rate } from '../types/lodgingRates';

const actionClass = 'min-h-11 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white disabled:opacity-50';

export function LodgingRate({ placeId, admin = false, startEditing = false }: {
  placeId: string; admin?: boolean; startEditing?: boolean;
}) {
  const auth = useAuth();
  const [snapshot, setSnapshot] = useState<{ rate: Rate | null; unavailable?: boolean } | null>(null);
  const [editing, setEditing] = useState(startEditing);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const path = `/places/${encodeURIComponent(placeId)}/nightly-rate`;

  useEffect(() => {
    const abort = new AbortController();
    void fuelApi<{ rate: Rate | null }>(path, { signal: abort.signal }).then(result => {
      if (!abort.signal.aborted) setSnapshot(current => current ?? result);
    }).catch(() => {
      if (!abort.signal.aborted) setSnapshot(current => current ?? { rate: null, unavailable: true });
    });
    return () => abort.abort();
  }, [path]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    setMessage('');
    const input = amount.trim();
    const decimal = /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(input) ? input.replaceAll('.', '') : input;
    const price = /^\d+(?:[,.]\d{1,2})?$/.test(decimal) ? Number(decimal.replace(',', '.')) : NaN;
    if (!Number.isFinite(price) || price <= 0) {
      setError('Informe uma diária maior que zero, com até duas casas decimais.');
      return;
    }
    setBusy(true);
    try {
      const result = await fuelApi<{ message: string; rate?: Rate }>(admin ? `/admin${path}` : path, {
        method: 'POST', body: JSON.stringify({ price })
      });
      if (result.rate) setSnapshot({ rate: result.rate });
      setMessage(result.message);
      setAmount('');
      setEditing(false);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };

  const rate = snapshot?.rate;
  return <section className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
    <h3 className="font-bold">Diária</h3>
    {rate ? <>
      <p className="text-base font-bold">{nightlyRateLabel(rate.price)}</p>
      <p className="text-xs text-slate-600">Valor informado em {new Date(rate.observedAt).toLocaleDateString('pt-BR')}.</p>
    </> : <p className="text-xs text-slate-600">{!snapshot ? 'Carregando diária…' : snapshot.unavailable ? 'Diária indisponível.' : 'Diária não informada.'}</p>}
    {message && <p role="status" className="text-sm text-emerald-800">{message}</p>}
    {editing && (admin || auth.user) ? <form onSubmit={submit} className="space-y-2">
      <label className="block text-xs font-semibold">Valor da diária (R$)
        <input required inputMode="decimal" maxLength={20} value={amount} onChange={event => setAmount(event.target.value)}
          placeholder="Ex. 230,00" className="mt-1 w-full rounded-xl border border-slate-200 bg-white p-3 text-base" />
      </label>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} className={actionClass}>{busy ? 'Salvando…' : admin ? 'Publicar diária' : 'Enviar para revisão'}</button>
        <button type="button" disabled={busy} className="min-h-11 rounded-xl px-3 text-sm text-slate-700" onClick={() => {
          setEditing(false); setError(''); setAmount('');
        }}>Cancelar</button>
      </div>
    </form> : <button type="button" disabled={!admin && auth.loading} className={actionClass} onClick={() => {
      setEditing(true); setMessage('');
      if (!admin && !auth.user) auth.promptLogin();
    }}>{admin ? 'Cadastrar ou atualizar diária' : editing && !auth.user ? 'Entrar para indicar diária' : 'Indicar diária'}</button>}
  </section>;
}
