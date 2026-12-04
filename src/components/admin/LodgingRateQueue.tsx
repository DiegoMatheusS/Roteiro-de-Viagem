import React, { useEffect, useState } from 'react';
import { fuelApi, FuelApiError } from '../../services/fuelApi';
import { nightlyRateLabel } from '../../services/mapPriceLabels';
import type { PageResult } from '../../types/admin';
import type { PendingLodgingRate } from '../../types/lodgingRates';
import { buttonClass, Pager, stamp, primaryButtonClass, dangerButtonClass } from './shared';

export function LodgingRateQueue({ onChange }: { onChange: () => void }) {
  const [result, setResult] = useState<PageResult<PendingLodgingRate> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [message, setMessage] = useState('');

  const load = async (page: number, signal?: AbortSignal) => {
    try {
      const next = await fuelApi<PageResult<PendingLodgingRate>>(`/admin/lodging-rates?page=${page}`, { signal });
      if (!signal?.aborted) setResult(next);
    } catch (error) {
      if (!signal?.aborted) setError((error as Error).message);
    }
  };

  useEffect(() => {
    const abort = new AbortController();
    void load(1, abort.signal);
    return () => abort.abort();
  }, []);

  const review = async (id: string, action: 'approve' | 'reject') => {
    if (busy || !result) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fuelApi<{ message: string }>(`/admin/lodging-rates/${encodeURIComponent(id)}/review`, {
        method: 'POST', body: JSON.stringify({ action })
      });
      setMessage(response.message);
      onChange();
      const total = result.total - 1;
      setResult({ ...result, items: result.items.filter(item => item.id !== id), total });
      await load(Math.min(result.page, Math.max(1, Math.ceil(total / result.pageSize))));
    } catch (error) {
      setError((error as Error).message);
      if (error instanceof FuelApiError && error.status === 404) await load(result.page);
    }
    finally { setBusy(false); }
  };

  const changePage = async (page: number) => {
    setBusy(true); setError('');
    await load(page);
    setBusy(false);
  };

  return <div className="space-y-3">
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {message && <p role="status" className="text-sm text-emerald-800">{message}</p>}
    {result && <>
      {!result.items.length && <p className="text-sm text-slate-600">Nenhuma diária pendente de revisão.</p>}
      {result.items.map(item => <article key={item.id} className="space-y-2 rounded-2xl border bg-white p-4">
        <h3 className="font-bold">{item.placeName}</h3>
        <p className="text-sm font-semibold">{nightlyRateLabel(item.price)}</p>
        <p className="text-xs text-slate-600">{item.contributor} · {stamp(item.observedAt)}</p>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} className={primaryButtonClass} onClick={() => review(item.id, 'approve')}>Aprovar diária</button>
          <button disabled={busy} className={dangerButtonClass} onClick={() => review(item.id, 'reject')}>Rejeitar diária</button>
        </div>
      </article>)}
      <fieldset disabled={busy}><Pager result={result} onPage={changePage} /></fieldset>
    </>}
    {!result && !error && <p role="status" className="text-sm text-slate-600">Carregando diárias…</p>}
  </div>;
}
