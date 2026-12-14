import { convoyService } from '../services/convoyService';
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { fuelApi,FuelApiError } from '../services/fuelApi';
import type { FuelUser } from '../types/fuel';
import { useModalScrollLock } from '../hooks/useModalScrollLock';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import {isNativeApp,TravelNative} from '../services/nativeApp';

function readCachedUser():FuelUser|null{
  try{const cached=JSON.parse(localStorage.getItem('rdv_auth_cache_v1')||'null');
    // Keep a remembered admin role so the in-app admin tools show right away, even before
    // /auth/me answers on a weak signal. It only drives the UI: the server checks every admin call.
    if(cached?.until>Date.now()&&typeof cached.user?.id==='string'&&typeof cached.user?.displayName==='string')
      return {...cached.user,role:cached.user.role==='admin'?'admin':'user'};}catch{}
  return null;
}
// Set while a logout still has to reach the server (slow or no signal). The user is signed out
// on the device at once; the server call finishes in the background and is retried later.
const LOGOUT_PENDING_KEY='rdv_logout_pending_v1';
const logoutPending=()=>{try{return localStorage.getItem(LOGOUT_PENDING_KEY)==='1';}catch{return false;}};
const setLogoutPending=(value:boolean)=>{try{if(value)localStorage.setItem(LOGOUT_PENDING_KEY,'1');else localStorage.removeItem(LOGOUT_PENDING_KEY);}catch{}};

const AuthContext = createContext<{ user: FuelUser | null; loading: boolean; promptLogin: () => void; promptAdminLogin: () => void; logout: () => Promise<void>; clearSession: () => void }>({ user: null, loading: true, promptLogin: () => {}, promptAdminLogin: () => {}, logout: async () => {}, clearSession: () => {} });
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children, adminOnly = false }: { children: React.ReactNode; adminOnly?: boolean }) {
  const [user, setUser] = useState<FuelUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  useModalScrollLock(open);
  const [register, setRegister] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingGoogleCredential, setPendingGoogleCredential] = useState<string | null>(null);
  // Admin com login em 2 etapas: depois da senha certa, o servidor pede o código do app autenticador.
  const [needsCode, setNeedsCode] = useState(false);
  // In-app admin tools: e-mail and password only, because Google sessions never grant admin rights.
  const [adminSignIn, setAdminSignIn] = useState(false);
  const passwordOnly = adminOnly || adminSignIn;
  const remember=(value:FuelUser|null)=>{if(value)localStorage.setItem('rdv_auth_cache_v1',JSON.stringify({user:value,until:Date.now()+7*86400000}));else localStorage.removeItem('rdv_auth_cache_v1');setUser(value);};
  // Bumped on logout and login, so a /auth/me answer that left before them cannot bring back the old account.
  const authGeneration=useRef(0);
  const serverLogout=useRef<Promise<void>|null>(null);
  const finishServerLogout=()=>{
    if(!serverLogout.current&&logoutPending())serverLogout.current=fuelApi('/auth/logout',{method:'POST',body:'{}'})
      .then(()=>setLogoutPending(false)).finally(()=>{serverLogout.current=null;});
    return serverLogout.current||Promise.resolve();
  };
  // A new sign-in must wait for an earlier logout to reach the server, or its reply could clear the new session cookie.
  const beforeSignIn=async()=>{await finishServerLogout().catch(()=>{});authGeneration.current++;};
  const signedIn=(value:FuelUser)=>{setLogoutPending(false);authGeneration.current++;remember(value);};
  useEffect(()=>{
    let disposed=false;
    // Open the app with the session remembered on this device and confirm it with
    // the server in the background. A weak signal must not hold the opening screen.
    // The admin panel always waits for the server, because it depends on the role.
    if(!adminOnly&&!logoutPending()){
      const cached=readCachedUser();
      if(cached){setUser(cached);setLoading(false);}
    }
    const load=async()=>{
      if(logoutPending()){
        // The last logout never reached the server: finish it before asking who is signed in.
        remember(null);
        try{await finishServerLogout();}catch{if(!disposed)setLoading(false);return;}
      }
      const generation=authGeneration.current;
      try{const result=await fuelApi<{user:FuelUser|null}>('/auth/me');if(!disposed&&generation===authGeneration.current&&!logoutPending())remember(result.user);}catch(error){if(disposed||generation!==authGeneration.current||logoutPending())return;// HTTP 429 e outras falhas temporarias nao invalidam a sessao local.
      if(error instanceof FuelApiError&&error.status<500&&error.status!==429)return;const cached=readCachedUser();if(cached)setUser(current=>current?.id===cached.id?current:cached);}finally{if(!disposed)setLoading(false);}};
    void load();const resume=()=>{if(!document.hidden)void load();};window.addEventListener('online',resume);document.addEventListener('visibilitychange',resume);
    return()=>{disposed=true;window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',resume);};
  },[]);
  useEffect(()=>{
    if(!open)return;
    const close=(event:Event)=>{event.preventDefault();setOpen(false);};
    window.addEventListener('rdv:close-overlay',close);
    return()=>window.removeEventListener('rdv:close-overlay',close);
  },[open]);
  // Sign out on the device at once. Stopping location sharing and telling the server
  // happen in the background, so a slow connection never leaves the button hanging.
  const logout = async () => {
    authGeneration.current++;
    void convoyService.stopSharing().catch(()=>{});
    setLogoutPending(true);
    remember(null);
    void finishServerLogout().catch(()=>{});
  };
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (pendingGoogleCredential && !adminOnly) {
      setBusy(true); setError('');
      try {
        await beforeSignIn();
        const result = await fuelApi<{ user: FuelUser }>('/auth/google', {
          method: 'POST', body: JSON.stringify({ credential: pendingGoogleCredential, password: form.get('password') })
        });
        signedIn(result.user); setPendingGoogleCredential(null); setOpen(false);
      } catch (error) { setError((error as Error).message); }
      finally { setBusy(false); }
      return;
    }
    if (register && !adminOnly && form.get('password') !== form.get('confirmPassword')) {
      setError('As senhas não coincidem. Digite a mesma senha nos dois campos.');
      return;
    }
    form.delete('confirmPassword');
    setBusy(true); setError('');
    try {
      await beforeSignIn();
      const result = await fuelApi<{ user: FuelUser }>(register && !adminOnly ? '/auth/register' : '/auth/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(form)) });
      signedIn(result.user); setNeedsCode(false); setOpen(false);
    } catch (error) {
      if (error instanceof FuelApiError && error.code === 'TOTP_REQUIRED') setNeedsCode(true);
      setError((error as Error).message);
    }
    finally { setBusy(false); }
  };
  const googleSignIn = async (credential: string) => {
    if (busy || adminOnly) return;
    setBusy(true); setError('');
    try {
      await beforeSignIn();
      const result = await fuelApi<{ user: FuelUser }>('/auth/google', { method: 'POST', body: JSON.stringify({ credential }) });
      signedIn(result.user); setPendingGoogleCredential(null); setOpen(false);
    } catch (error) {
      if (error instanceof FuelApiError && error.code === 'GOOGLE_LINK_PASSWORD_REQUIRED') {
        setPendingGoogleCredential(credential); setRegister(false);
        setError('Para manter seu cadastro e seus dados, confirme sua senha atual uma única vez.');
      } else setError((error as Error).message);
    }
    finally { setBusy(false); }
  };
  return <AuthContext.Provider value={{ user, loading, promptLogin: () => { setError(''); setNeedsCode(false); setPendingGoogleCredential(null); setAdminSignIn(false); setOpen(true); },
    promptAdminLogin: () => { setError(''); setNeedsCode(false); setPendingGoogleCredential(null); setRegister(false); setAdminSignIn(true); setOpen(true); }, logout, clearSession: () => remember(null) }}>
    {children}
    {open && <div className="fixed inset-0 z-90 bg-slate-900/60 p-4 flex items-center justify-center" role="dialog" aria-modal="true" aria-label={adminOnly ? "Acesso administrativo" : "Conta do viajante"}>
      <form onSubmit={submit} className="w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto bg-white rounded-3xl p-6 space-y-4 shadow-xl">
        <div className="flex justify-between items-center gap-2"><div className="flex items-center gap-2"><img src="/ruavo-logo.png" alt="" className="w-9 h-9 object-contain" /><h2 className="font-bold">{adminOnly ? 'Entrar no painel administrativo' : adminSignIn ? 'Entrar como administrador' : register ? 'Criar conta' : 'Entrar no RUAVO'}</h2></div><button type="button" aria-label="Fechar login" onClick={() => setOpen(false)}>✕</button></div>
        <p className="text-xs text-slate-500">{adminOnly ? 'Acesso exclusivo a administradores previamente autorizados.' : adminSignIn ? 'Para cadastrar estabelecimentos, entre com o e-mail e a senha da conta de administrador. O login com Google não libera as funções de administrador.' : pendingGoogleCredential ? 'Sua conta Google foi confirmada. Para associar um cadastro já existente, informe a senha atual dele.' : 'Use sua conta para sincronizar viagens e garagem. Navegar e reportar ocorrências não exigem login.'}</p>
        {register && !adminOnly && !pendingGoogleCredential && <label className="block text-xs font-semibold">Nome de exibição<input name="displayName" required minLength={2} maxLength={50} className="mt-1 w-full border rounded-xl p-3" autoComplete="name" /></label>}
        {!pendingGoogleCredential && <label className="block text-xs font-semibold">E-mail<input name="email" type="email" required className="mt-1 w-full border rounded-xl p-3" autoComplete="email" /></label>}
        <label className="block text-xs font-semibold">{pendingGoogleCredential ? 'Senha atual do cadastro' : 'Senha'}<input name="password" type="password" required minLength={register && !adminOnly && !pendingGoogleCredential ? 10 : 1} maxLength={128} className="mt-1 w-full border rounded-xl p-3" autoComplete={register && !adminOnly && !pendingGoogleCredential ? 'new-password' : 'current-password'} /></label>
        {needsCode && !register && !pendingGoogleCredential && <label className="block text-xs font-semibold">Código de verificação<input name="code" required autoFocus inputMode="text" autoComplete="one-time-code" maxLength={20} placeholder="6 dígitos ou código de recuperação" className="mt-1 w-full border rounded-xl p-3 tracking-widest" /></label>}
        {register && !adminOnly && !pendingGoogleCredential && <label className="block text-xs font-semibold">Repetir senha<input name="confirmPassword" type="password" required minLength={10} maxLength={128} className="mt-1 w-full border rounded-xl p-3" autoComplete="new-password" /></label>}
        {!passwordOnly && !pendingGoogleCredential && <GoogleSignInButton disabled={busy} onCredential={googleSignIn} onError={message => setError(message)} />}
        {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
        {!adminOnly && /código 10/.test(error) && isNativeApp() &&
          <button type="button" className="w-full min-h-11 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-800"
            onClick={()=>{void TravelNative.copyText({text:error}).catch(()=>{});}}>
            Copiar diagnóstico de assinatura Google
          </button>}
        <button disabled={busy} className="w-full bg-emerald-600 text-white font-bold rounded-xl p-3 disabled:opacity-50">{busy ? 'Aguarde...' : adminOnly ? 'Entrar no painel' : adminSignIn ? 'Entrar como administrador' : pendingGoogleCredential ? 'Vincular Google e entrar' : register ? 'Criar minha conta' : 'Entrar'}</button>
        {!passwordOnly && (pendingGoogleCredential
          ? <button type="button" onClick={() => { setPendingGoogleCredential(null); setError(''); }} className="text-xs font-semibold text-emerald-700">Entrar de outra forma</button>
          : <button type="button" onClick={() => { setRegister(!register); setNeedsCode(false); setError(''); }} className="text-xs font-semibold text-emerald-700">{register ? 'Já tenho conta' : 'Ainda não tenho conta'}</button>)}
        {/* Discreet entry for the admin password sign-in (Android app only); Google sign-in never grants admin. */}
        {!adminOnly && !pendingGoogleCredential && !register && (isNativeApp() || import.meta.env.DEV) && (adminSignIn
          ? <button type="button" onClick={() => { setAdminSignIn(false); setNeedsCode(false); setError(''); }} className="block text-[11px] text-slate-400">Voltar ao login normal</button>
          : <button type="button" onClick={() => { setAdminSignIn(true); setNeedsCode(false); setError(''); }} className="block text-[11px] text-slate-400">Acesso da equipe</button>)}
      </form>
    </div>}
  </AuthContext.Provider>;
}

