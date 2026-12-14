import React, { useEffect, useState } from 'react';
import { renderSVG } from 'uqr';
import { fuelApi } from '../../services/fuelApi';
import { dangerButtonClass, inputClass, primaryButtonClass, secondaryButtonClass, stamp } from './shared';

type Status = { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number };
type Setup = { secret: string; otpauthUrl: string };

const groupKey = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
    <p className="text-sm font-semibold text-amber-900">Guarde estes códigos de recuperação agora. Eles aparecem só uma vez.</p>
    <p className="text-xs text-amber-900">Cada código entra uma única vez no lugar do código do app, se você perder ou trocar de celular.</p>
    <ul aria-label="Códigos de recuperação" className="grid grid-cols-2 gap-2 font-mono text-sm">
      {codes.map(code => <li key={code} className="rounded-lg bg-white px-3 py-1.5 text-center">{code}</li>)}
    </ul>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={secondaryButtonClass} onClick={() => {
        void navigator.clipboard?.writeText(codes.join('\n')).then(() => setCopied(true)).catch(() => {});
      }}>{copied ? 'Copiados' : 'Copiar códigos'}</button>
      <button type="button" className={primaryButtonClass} onClick={onDone}>Já guardei os códigos</button>
    </div>
  </div>;
}

export function TwoFactorSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [mode, setMode] = useState<'idle' | 'disable' | 'regenerate'>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () => fuelApi<Status>('/admin/2fa').then(setStatus).catch(failure => setError((failure as Error).message));
  useEffect(() => { void load(); }, []);

  const run = async (event: React.FormEvent<HTMLFormElement>, action: (data: FormData) => Promise<void>) => {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true); setError('');
    try { await action(new FormData(form)); form.reset(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };

  const qr = setup ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderSVG(setup.otpauthUrl, { border: 2 }))}` : '';

  return <section className="max-w-2xl space-y-4 rounded-2xl border bg-white p-5 md:p-7" aria-labelledby="two-factor-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="two-factor-title" className="font-bold text-base">Login em 2 etapas</h3>
      {status && <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${status.enabled ? 'bg-green-50 text-green-800' : 'bg-slate-100 text-slate-700'}`}>
        {status.enabled ? 'Ativo' : 'Desativado'}
      </span>}
    </div>
    <p className="text-sm text-slate-600">Além da senha, o painel e o app pedem um código de 6 dígitos gerado no seu celular
      (Google Authenticator, Microsoft Authenticator, 2FAS ou outro app autenticador).</p>

    {codes ? <RecoveryCodes codes={codes} onDone={() => { setCodes(null); void load(); }} />
    : status?.enabled ? <>
      <p className="text-sm text-slate-700">Ativo desde {status.enabledAt ? stamp(status.enabledAt) : '—'}. Códigos de recuperação disponíveis: <strong>{status.recoveryCodesLeft}</strong>.</p>
      {mode === 'idle' ? <div className="flex flex-wrap gap-2">
        <button type="button" className={secondaryButtonClass} onClick={() => { setError(''); setMode('regenerate'); }}>Gerar novos códigos de recuperação</button>
        <button type="button" className={dangerButtonClass} onClick={() => { setError(''); setMode('disable'); }}>Desativar</button>
      </div> : <form className="space-y-3" onSubmit={event => run(event, async data => {
        const body = JSON.stringify({ currentPassword: data.get('currentPassword'), code: data.get('code') });
        if (mode === 'disable') { await fuelApi('/admin/2fa/disable', { method: 'POST', body }); setMode('idle'); await load(); }
        else { const result = await fuelApi<{ recoveryCodes: string[] }>('/admin/2fa/recovery-codes', { method: 'POST', body }); setMode('idle'); setCodes(result.recoveryCodes); }
      })}>
        <label className="block text-sm font-semibold">Senha atual
          <input name="currentPassword" type="password" required autoComplete="current-password" maxLength={128} className={`${inputClass} mt-1`} />
        </label>
        <label className="block text-sm font-semibold">Código do app ou de recuperação
          <input name="code" required autoComplete="one-time-code" maxLength={20} className={`${inputClass} mt-1 tracking-widest`} />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={mode === 'disable' ? dangerButtonClass : primaryButtonClass}>
            {busy ? 'Aguarde...' : mode === 'disable' ? 'Desativar login em 2 etapas' : 'Gerar novos códigos'}
          </button>
          <button type="button" className={secondaryButtonClass} onClick={() => { setMode('idle'); setError(''); }}>Cancelar</button>
        </div>
      </form>}
    </>
    : setup ? <form className="space-y-3" onSubmit={event => run(event, async data => {
        const result = await fuelApi<{ recoveryCodes: string[] }>('/admin/2fa/enable', { method: 'POST', body: JSON.stringify({ code: data.get('code') }) });
        setSetup(null); setCodes(result.recoveryCodes);
      })}>
      <p className="text-sm text-slate-700">1. No app autenticador, escaneie o QR code (ou digite a chave).</p>
      <div className="flex flex-wrap items-center gap-4">
        <img src={qr} alt="QR code para o app autenticador" width={176} height={176} className="rounded-lg border" />
        <div className="text-sm">
          <p className="text-slate-600">Chave</p>
          <p className="font-mono text-base break-all" aria-label="Chave do autenticador">{groupKey(setup.secret)}</p>
        </div>
      </div>
      <label className="block text-sm font-semibold">2. Digite o código de 6 dígitos que o app mostra
        <input name="code" required inputMode="numeric" pattern="[0-9 ]{6,7}" autoComplete="one-time-code" maxLength={7} className={`${inputClass} mt-1 tracking-widest`} />
      </label>
      <p className="text-xs text-slate-500">O login em 2 etapas só passa a valer depois deste código. Até lá, nada muda no seu acesso.</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className={primaryButtonClass}>{busy ? 'Confirmando...' : 'Confirmar e ativar'}</button>
        <button type="button" className={secondaryButtonClass} onClick={() => { setSetup(null); setError(''); }}>Cancelar</button>
      </div>
    </form>
    : status && <form className="space-y-3" onSubmit={event => run(event, async data => {
        setSetup(await fuelApi<Setup>('/admin/2fa/setup', { method: 'POST', body: JSON.stringify({ currentPassword: data.get('currentPassword') }) }));
      })}>
      <label className="block text-sm font-semibold">Senha atual
        <input name="currentPassword" type="password" required autoComplete="current-password" maxLength={128} className={`${inputClass} mt-1`} />
      </label>
      <button type="submit" disabled={busy} className={primaryButtonClass}>{busy ? 'Aguarde...' : 'Configurar login em 2 etapas'}</button>
    </form>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
  </section>;
}
