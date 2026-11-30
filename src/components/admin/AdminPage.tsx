import React, { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { fuelApi } from '../../services/fuelApi';
import { TollQueue } from './TollQueue';
import { FuelQueue } from './FuelQueue';
import { LodgingRateQueue } from './LodgingRateQueue';
import { RoadAlertsQueue } from './RoadAlertsQueue';
import { PlacesManager } from './PlacesManager';
import { ReviewManager, UsersManager } from './CommunityManager';
import { PasswordSettings } from './PasswordSettings';
import { EmailSettings } from './EmailSettings';
import { FeedbackEmailStatus } from './FeedbackEmailStatus';

const tabs = [ ['places', 'Cadastro'], ['requests', 'Solicitações'], ['users', 'Usuários'], ['audit', 'Histórico de ações'], ['settings', 'Configurações'] ] as const;
const requestTabs = [ ['fuel', 'Combustíveis e fotos'], ['lodgingRates', 'Diárias de hospedagem'], ['tolls', 'Tarifas de pedágio'], ['roadAlerts', 'Alertas de estrada'], ['comments', 'Comentários'], ['reports', 'Denúncias'] ] as const;
export default function AdminPage({ standalone = false }: { standalone?: boolean }) {
  const appUrl = standalone ? (import.meta.env.VITE_PUBLIC_APP_URL || '') : '/';
  const auth = useAuth();
  const [tab, setTab] = useState<typeof tabs[number][0]>('places');
  const [requestTab, setRequestTab] = useState<typeof requestTabs[number][0]>('fuel');
  const [counts, setCounts] = useState<Record<string, number>>({}), [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const refresh = () => { fuelApi<Record<string, number>>('/admin/summary').then(setCounts).catch(error => setError(error.message)); };
  useEffect(() => { if (auth.user?.role === 'admin') refresh(); }, [auth.user?.id]);
  return <div className="min-h-screen bg-slate-50 text-slate-900 font-sans"><header className="bg-white border-b"><div className="max-w-7xl mx-auto px-5 py-5 flex flex-wrap gap-4 justify-between items-center"><div>{appUrl ? <a href={appUrl} className="text-sm font-bold text-emerald-700">Roteiro de Viagem</a> : <span className="text-sm font-bold text-emerald-700">Roteiro de Viagem</span>}<h1 className="text-2xl font-bold mt-1">Painel administrativo</h1></div><div className="flex items-center gap-4 text-sm">{appUrl && <a href={appUrl} className="text-slate-600">{standalone ? "Abrir aplicativo" : "Voltar ao aplicativo"}</a>}{auth.user && <button onClick={() => auth.logout().catch(error => setError(error.message))}>Sair</button>}</div></div></header>
    {auth.loading ? <p className="max-w-7xl mx-auto p-5">Verificando acesso...</p> : auth.user?.role !== 'admin' ? <section className="max-w-lg mx-auto my-12 bg-white border rounded-3xl p-7 space-y-4"><h2 className="text-lg font-bold">Acesso exclusivo do administrador</h2><p className="text-sm text-slate-600">Entre com uma conta autorizada para gerenciar o aplicativo.</p>{notice && <p role="status" className="text-sm text-emerald-800 bg-emerald-50 rounded-xl p-3">{notice}</p>}{!auth.user && <button onClick={auth.promptLogin} className="bg-emerald-600 text-white rounded-xl p-3 font-bold">Entrar como administrador</button>}{auth.user && <p className="text-sm text-rose-700">Sua conta não tem permissão para acessar este painel.</p>}</section> : <main className="max-w-7xl mx-auto p-5 md:p-8 space-y-6">
      <div className="flex flex-wrap gap-3 text-sm"><span className="bg-white border rounded-xl px-4 py-3">{counts.tolls || 0} tarifas de pedágio pendentes</span><span className="bg-white border rounded-xl px-4 py-3">{counts.photos || 0} fotos pendentes</span><span className="bg-white border rounded-xl px-4 py-3">{counts.prices || 0} preços pendentes</span><span className="bg-white border rounded-xl px-4 py-3">{counts.comments || 0} comentários pendentes</span><span className="bg-white border rounded-xl px-4 py-3">{counts.reports || 0} denúncias abertas</span></div>
      <nav aria-label="Seções administrativas" className="flex flex-wrap gap-2 border-b pb-4">{tabs.map(([id, title]) => <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => { setTab(id); setError(''); }} className={`rounded-xl px-4 py-3 text-sm font-semibold ${tab === id ? 'bg-emerald-600 text-white' : 'bg-white border text-slate-600'}`}>{title}</button>)}</nav>
      {error && <p role="alert" className="bg-rose-50 text-rose-700 p-3 rounded-xl text-sm">{error}</p>}
      {tab === 'requests' && <section className="space-y-5">
        <div><h2 className="text-xl font-bold">Solicitações</h2><p className="text-sm text-slate-500 mt-1">Confira as contribuições dos viajantes antes de publicar.</p></div>
        <nav aria-label="Tipos de solicitação" className="flex flex-wrap gap-2">{requestTabs.map(([id, title]) => <button key={id} aria-current={requestTab === id ? 'page' : undefined} onClick={() => setRequestTab(id)} className={`rounded-xl px-4 py-3 text-sm font-semibold ${requestTab === id ? 'bg-slate-800 text-white' : 'bg-white border text-slate-600'}`}>{title}{` (${id === 'fuel' ? (counts.photos || 0) + (counts.prices || 0) : counts[id] || 0})`}</button>)}</nav>
        {requestTab === 'tolls' && <TollQueue onChange={refresh} />}
        {requestTab === 'fuel' && <FuelQueue onChange={refresh} />}
        {requestTab === 'lodgingRates' && <LodgingRateQueue onChange={refresh} />}
        {requestTab === 'roadAlerts' && <RoadAlertsQueue onChange={refresh} />}
        {['comments', 'reports'].includes(requestTab) && <ReviewManager key={requestTab} section={requestTab as 'comments' | 'reports'} onChange={refresh} />}
      </section>}
      {tab === 'places' && <PlacesManager onChange={refresh} />}{tab === 'users' && <UsersManager onChange={refresh} />}{tab === 'audit' && <ReviewManager section="audit" onChange={refresh} />}{tab === 'settings' && <><FeedbackEmailStatus/><PasswordSettings onPasswordChanged={message => { setNotice(message); auth.clearSession(); }} /><EmailSettings onEmailChanged={message => { setNotice(message); auth.clearSession(); }} /></>}
    </main>}
  </div>;
}

