import React, { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FUEL_OPTIONS } from '../../types/fuel';
import type { PageResult, PriceHistory } from '../../types/admin';
import { useModalScrollLock } from '../../hooks/useModalScrollLock';

export const inputClass = 'w-full border border-slate-300 bg-white rounded-xl px-3 py-2.5 text-sm placeholder:text-slate-400';
export const buttonClass = 'rounded-xl px-4 py-2.5 text-sm font-semibold border border-slate-200 shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
export const actionButtonClass = `${buttonClass} inline-flex min-h-11 items-center justify-center gap-2
  cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600
  motion-safe:transition-[scale,background-color] motion-safe:duration-150 motion-safe:enabled:active:scale-95`;
// Botões do painel: uma base comum e variações por intenção (principal, neutra, aprovar, alerta, perigo).
const buttonBase = `inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold
  shadow-xs cursor-pointer disabled:cursor-not-allowed disabled:opacity-50
  focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600
  motion-safe:transition-[scale,background-color] motion-safe:duration-150 motion-safe:enabled:active:scale-95`;
export const primaryButtonClass = `${buttonBase} border-blue-600 bg-blue-600 text-white enabled:hover:bg-blue-700`;
export const secondaryButtonClass = `${buttonBase} border-slate-300 bg-white text-slate-700 enabled:hover:bg-slate-50`;
export const approveButtonClass = `${buttonBase} border-green-200 bg-green-50 text-green-800 enabled:hover:bg-green-100`;
export const warningButtonClass = `${buttonBase} border-amber-200 bg-amber-50 text-amber-800 enabled:hover:bg-amber-100`;
export const dangerButtonClass = `${buttonBase} border-rose-200 bg-rose-50 text-rose-700 enabled:hover:bg-rose-100`;
export const darkButtonClass = `${buttonBase} border-slate-800 bg-slate-800 text-white enabled:hover:bg-slate-900`;
export const badgeClass = 'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold';
export const stamp = (date: string) => new Date(date).toLocaleString('pt-BR');
export function Pager({ result, onPage }: { result: PageResult<unknown>; onPage: (page: number) => void }) {
  return <div className="flex flex-wrap gap-3 items-center text-xs py-3 text-slate-500"><span className="mr-auto">{result.total} registro(s) · página {result.page}</span><button className={secondaryButtonClass} disabled={result.page <= 1} onClick={() => onPage(result.page - 1)}>Anterior</button><button className={secondaryButtonClass} disabled={result.page * result.pageSize >= result.total} onClick={() => onPage(result.page + 1)}>Próxima</button></div>;
}
export function History({ items }: { items: PriceHistory[] }) {
  return <details className="border rounded-xl p-3 text-xs"><summary className="font-bold cursor-pointer">Histórico de preços ({items.length} últimas atualizações)</summary><div className="overflow-x-auto mt-3"><table className="w-full text-left"><thead><tr className="text-slate-500"><th className="p-2">Combustível</th><th className="p-2">Valor</th><th className="p-2">Informação</th><th className="p-2">Estado</th><th className="p-2">Revisor</th></tr></thead><tbody>{items.map(item => <tr key={item.id} className="border-t"><td className="p-2">{item.customLabel || FUEL_OPTIONS.find(f => f.id === item.fuelType)?.label}</td><td className="p-2 whitespace-nowrap">R$ {item.price.toFixed(3).replace('.', ',')}</td><td className="p-2 whitespace-nowrap">{stamp(item.observedAt)}</td><td className="p-2">{item.status === 'published' ? 'Publicado' : item.status === 'pending_review' ? 'Pendente' : item.status === 'reviewed' ? 'Revisado' : 'Rejeitado'}</td><td className="p-2">{item.reviewer || '—'}</td></tr>)}</tbody></table>{!items.length && <p className="text-slate-500">Sem preços anteriores.</p>}</div></details>;
}
export function AdminDialog({ title, busy = false, wide = false, onClose, children }: {
  title: string; busy?: boolean; wide?: boolean; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useModalScrollLock();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label={title} aria-modal="true" onCancel={event => {
    event.preventDefault();
    if (!busy) onClose();
  }} className={`fixed inset-0 m-auto max-h-[90dvh] w-11/12 overflow-y-auto overscroll-contain rounded-2xl bg-white
    text-slate-900 shadow-2xl backdrop:bg-slate-900/60 motion-safe:animate-[role-dialog-enter_.2s_ease-out_both]
    ${wide ? 'max-w-3xl' : 'max-w-md'}`}>
    {children}
  </dialog>;
}
export function ConfirmAction({ title, description, action, onClose }: { title: string; description: string; action: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const confirm = async () => {
    setBusy(true); setError('');
    try { await action(); onClose(); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <AdminDialog title={title} busy={busy} onClose={onClose}>
    <section className="space-y-4 p-5 sm:p-6">
      <h2 className="text-lg font-bold">{title}</h2>
      <p className="text-sm text-slate-600">{description}</p>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" autoFocus disabled={busy} className={actionButtonClass} onClick={onClose}>Cancelar</button>
        <button type="button" disabled={busy} aria-busy={busy} className={`${actionButtonClass} border-rose-700 bg-rose-700 text-white hover:bg-rose-800`}
          onClick={() => void confirm()}>{busy ? 'Excluindo…' : 'Confirmar exclusão'}</button>
      </div>
    </section>
  </AdminDialog>;
}
