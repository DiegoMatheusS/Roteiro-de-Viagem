import React, { useEffect, useState } from 'react';
import {
  Camera, ExternalLink, Fuel, History as HistoryIcon, Inbox, LogOut, MapPin,
  Luggage, MessageSquare, Settings, ShieldAlert, ShieldCheck, Ticket, Users,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { fuelApi } from '../../services/fuelApi';
import { TollQueue } from './TollQueue';
import { FuelQueue } from './FuelQueue';
import { LodgingRateQueue } from './LodgingRateQueue';
import { RoadAlertsQueue } from './RoadAlertsQueue';
import { PlacesManager } from './PlacesManager';
import { VacationRoutesManager } from './VacationRoutesManager';
import { ReviewManager, UsersManager } from './CommunityManager';
import { PasswordSettings } from './PasswordSettings';
import { EmailSettings } from './EmailSettings';
import { TwoFactorSettings } from './TwoFactorSettings';
import { FeedbackEmailStatus } from './FeedbackEmailStatus';
import './admin.css';
// Importada pelo Vite: o repositório roteiroadmin publica só a pasta assets/, sem os arquivos de public/.
import ruavoLogo from '../../assets/ruavo-logo.png';

const tabs = [ ['places', 'Cadastro'], ['vacation', 'Rotas de férias'], ['requests', 'Solicitações'], ['users', 'Usuários'], ['audit', 'Histórico de ações'], ['settings', 'Configurações'] ] as const;
const requestTabs = [ ['fuel', 'Combustíveis e fotos'], ['lodgingRates', 'Diárias de hospedagem'], ['tolls', 'Tarifas de pedágio'], ['roadAlerts', 'Alertas de estrada'], ['comments', 'Comentários'], ['reports', 'Denúncias'] ] as const;
type Tab = typeof tabs[number][0];
type RequestTab = typeof requestTabs[number][0];

const tabIcons: Record<Tab, LucideIcon> = { places: MapPin, vacation: Luggage, requests: Inbox, users: Users, audit: HistoryIcon, settings: Settings };
const tabIntro: Record<Tab, string> = {
  places: 'Locais e atrações que aparecem no mapa e nos roteiros.',
  vacation: 'Trajetos prontos com paradas do Explorar, em “Para passear nas férias”.',
  requests: 'Confira as contribuições dos viajantes antes de publicar.',
  users: 'Contas cadastradas no RUAVO.',
  audit: 'Registro das ações feitas no painel.',
  settings: 'Acesso e notificações do administrador.',
};
// The summary cards keep the full sentence as text so screen readers and tests read "3 tarifas de pedágio pendentes".
const stats: { key: string; label: string; icon: LucideIcon; tone: string; target: RequestTab }[] = [
  { key: 'tolls', label: 'tarifas de pedágio pendentes', icon: Ticket, tone: 'bg-blue-50 text-blue-700', target: 'tolls' },
  { key: 'photos', label: 'fotos pendentes', icon: Camera, tone: 'bg-teal-50 text-teal-700', target: 'fuel' },
  { key: 'prices', label: 'preços pendentes', icon: Fuel, tone: 'bg-amber-50 text-amber-700', target: 'fuel' },
  { key: 'comments', label: 'comentários pendentes', icon: MessageSquare, tone: 'bg-violet-50 text-violet-700', target: 'comments' },
  { key: 'reports', label: 'denúncias abertas', icon: ShieldAlert, tone: 'bg-rose-50 text-rose-700', target: 'reports' },
];

function Brand({ appUrl }: { appUrl: string }) {
  const content = <><img src={ruavoLogo} alt="" width="44" height="44" className="h-11 w-11 shrink-0 rounded-2xl bg-white object-contain p-0.5 shadow-[0_1px_3px_rgb(16_24_40_/_.12)] ring-1 ring-slate-200" />
    <span className="leading-tight"><span className="block text-lg font-extrabold tracking-tight text-slate-900">RUAVO</span>
      <span className="block text-[11px] font-semibold uppercase tracking-[.14em] text-blue-600">Admin</span></span></>;
  return appUrl
    ? <a href={appUrl} className="flex items-center gap-3 rounded-xl" aria-label="RUAVO, abrir aplicativo">{content}</a>
    : <span className="flex items-center gap-3">{content}</span>;
}

export default function AdminPage({ standalone = false }: { standalone?: boolean }) {
  const appUrl = standalone ? (import.meta.env.VITE_PUBLIC_APP_URL || '') : '/';
  const auth = useAuth();
  const [tab, setTab] = useState<Tab>('places');
  const [requestTab, setRequestTab] = useState<RequestTab>('fuel');
  const [counts, setCounts] = useState<Record<string, number>>({}), [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const refresh = () => { fuelApi<Record<string, number>>('/admin/summary').then(setCounts).catch(error => setError(error.message)); };
  useEffect(() => { if (auth.user?.role === 'admin') refresh(); }, [auth.user?.id]);
  const requestCount = (id: RequestTab) => id === 'fuel' ? (counts.photos || 0) + (counts.prices || 0) : counts[id] || 0;
  const pendingTotal = requestTabs.reduce((sum, [id]) => sum + requestCount(id), 0);
  const isAdmin = auth.user?.role === 'admin';
  const current = tabs.find(([id]) => id === tab)!;
  const logout = () => auth.logout().catch(error => setError(error.message));
  const openTab = (id: Tab) => { setTab(id); setError(''); };

  if (auth.loading || !isAdmin) return <div className="ruavo-admin min-h-screen flex flex-col">
    <header className="px-5 py-4 sm:px-8"><Brand appUrl={appUrl} /></header>
    <main className="flex flex-1 items-center justify-center px-4 pb-16">
      {auth.loading ? <p role="status" className="text-sm text-slate-500">Verificando acesso...</p> :
      <section className="w-full max-w-md rounded-3xl border bg-white p-7 sm:p-9 shadow-[0_24px_48px_-24px_rgb(16_24_40_/_.25)] space-y-5">
        <div className="flex flex-col items-center gap-3 pb-2 text-center"><img src={ruavoLogo} alt="RUAVO" width="96" height="96" className="h-24 w-24 object-contain" /><span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-xs font-bold uppercase tracking-[.12em] text-blue-700"><ShieldCheck size={14} aria-hidden="true" />Área do administrador</span></div>
        <div className="space-y-2 text-center"><h2 className="text-xl font-bold">Acesso exclusivo do administrador</h2>
          <p className="text-sm leading-relaxed text-slate-600">Entre com uma conta autorizada para gerenciar o aplicativo.</p></div>
        {notice && <p role="status" className="text-sm text-emerald-800 bg-emerald-50 rounded-xl p-3">{notice}</p>}
        {!auth.user && <button onClick={auth.promptLogin} className="w-full rounded-xl bg-blue-600 px-4 py-3.5 font-bold text-white shadow-sm hover:bg-blue-700">Entrar como administrador</button>}
        {auth.user && <><p className="text-sm text-rose-700">Sua conta não tem permissão para acessar este painel.</p>
          <button onClick={logout} className="w-full rounded-xl border px-4 py-3 text-sm font-semibold hover:bg-slate-50">Sair</button></>}
        {appUrl && <a href={appUrl} className="flex items-center justify-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-slate-800">{standalone ? 'Abrir aplicativo' : 'Voltar ao aplicativo'}<ExternalLink size={14} aria-hidden="true" /></a>}
      </section>}
    </main>
  </div>;

  return <div className="ruavo-admin ruavo-admin-shell min-h-screen lg:flex">
    <aside className="sticky top-0 z-30 border-b bg-white/95 backdrop-blur lg:h-screen lg:w-64 lg:shrink-0 lg:border-b-0 lg:border-r lg:bg-white">
      <div className="flex items-center justify-between gap-3 px-4 py-3 lg:px-5 lg:py-6">
        <Brand appUrl={appUrl} />
        <button onClick={logout} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 lg:hidden"><LogOut size={16} aria-hidden="true" />Sair</button>
      </div>
      <nav aria-label="Seções administrativas" className="ruavo-admin-nav-scroll flex gap-1 overflow-x-auto px-3 pb-3 lg:flex-col lg:px-3 lg:pb-0">
        {tabs.map(([id, title]) => {
          const Icon = tabIcons[id], active = tab === id;
          return <button key={id} aria-current={active ? 'page' : undefined} onClick={() => openTab(id)}
            className={`flex shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors lg:w-full ${active ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}>
            <Icon size={18} aria-hidden="true" className={active ? 'text-blue-600' : 'text-slate-400'} />
            {title}
            {id === 'requests' && pendingTotal > 0 && <span aria-hidden="true" className="ml-auto rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">{pendingTotal}</span>}
          </button>;
        })}
      </nav>
      <div className="hidden lg:absolute lg:inset-x-0 lg:bottom-0 lg:block border-t p-4 space-y-1">
        <p className="truncate px-3 text-xs text-slate-500">Conectado como <strong className="font-semibold text-slate-700">{auth.user?.displayName || 'Administrador'}</strong></p>
        {appUrl && <a href={appUrl} className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100"><ExternalLink size={16} aria-hidden="true" className="text-slate-400" />{standalone ? 'Abrir aplicativo' : 'Voltar ao aplicativo'}</a>}
        <button onClick={logout} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100"><LogOut size={16} aria-hidden="true" className="text-slate-400" />Sair</button>
      </div>
    </aside>

    <div className="min-w-0 flex-1">
      <header className="mx-auto max-w-6xl px-4 pt-6 sm:px-6 lg:px-10 lg:pt-10">
        <p className="text-xs font-bold uppercase tracking-[.14em] text-blue-600">Painel administrativo</p>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">{current[1]}</h1>
        <p className="mt-1 text-sm text-slate-500">{tabIntro[tab]}</p>
      </header>
      <main className="ruavo-admin-main mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        <section aria-label="Pendências" className="ruavo-admin-nav-scroll -mx-4 flex gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:grid sm:grid-cols-3 sm:px-0 xl:grid-cols-5">
          {stats.map(({ key, label, icon: Icon, tone, target }) => <a key={key} href="#solicitacoes" onClick={event => { event.preventDefault(); openTab('requests'); setRequestTab(target); }}
            className="ruavo-admin-stat relative flex min-w-[168px] shrink-0 items-start gap-3 sm:min-w-0 rounded-2xl border bg-white p-4 shadow-[0_1px_2px_rgb(16_24_40_/_.05)]">
            <span aria-hidden="true" className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone}`}><Icon size={20} /></span>
            <span className="min-w-0">
              <span aria-hidden="true" className="block text-2xl font-extrabold leading-none tabular-nums">{counts[key] || 0}</span>
              <span aria-hidden="true" className="mt-1 block text-xs font-medium leading-snug text-slate-500">{label}</span>
              <span className="sr-only">{counts[key] || 0} {label}</span>
            </span>
          </a>)}
        </section>
        {error && <p role="alert" className="bg-rose-50 text-rose-700 p-3 rounded-xl text-sm">{error}</p>}
        {tab === 'requests' && <section className="space-y-5">
          <nav aria-label="Tipos de solicitação" className="ruavo-admin-nav-scroll -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">{requestTabs.map(([id, title]) => {
            const active = requestTab === id, count = requestCount(id);
            return <button key={id} aria-current={active ? 'page' : undefined} onClick={() => setRequestTab(id)}
              className={`relative inline-flex shrink-0 items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition-colors ${active ? 'border-blue-600 bg-blue-600 text-white' : 'bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'}`}>
              {title}<span className="sr-only"> (</span><span className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${active ? 'bg-white/20 text-white' : count ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-500'}`}>{count}</span><span className="sr-only">)</span>
            </button>;
          })}</nav>
          {requestTab === 'tolls' && <TollQueue onChange={refresh} />}
          {requestTab === 'fuel' && <FuelQueue onChange={refresh} />}
          {requestTab === 'lodgingRates' && <LodgingRateQueue onChange={refresh} />}
          {requestTab === 'roadAlerts' && <RoadAlertsQueue onChange={refresh} />}
          {['comments', 'reports'].includes(requestTab) && <ReviewManager key={requestTab} section={requestTab as 'comments' | 'reports'} onChange={refresh} />}
        </section>}
        {tab === 'places' && <PlacesManager onChange={refresh} />}{tab === 'vacation' && <VacationRoutesManager onChange={refresh} />}{tab === 'users' && <UsersManager onChange={refresh} />}{tab === 'audit' && <ReviewManager section="audit" onChange={refresh} />}{tab === 'settings' && <div className="space-y-6"><FeedbackEmailStatus/><PasswordSettings onPasswordChanged={message => { setNotice(message); auth.clearSession(); }} /><TwoFactorSettings /><EmailSettings onEmailChanged={message => { setNotice(message); auth.clearSession(); }} /></div>}
      </main>
    </div>
  </div>;
}
