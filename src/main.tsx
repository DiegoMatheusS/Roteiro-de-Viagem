import {createRoot} from 'react-dom/client';
// Inter is bundled with the app: no render-blocking request to Google Fonts,
// and the same typography offline or on a weak signal.
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/inter/latin-800.css';
import './index.css';
import 'leaflet/dist/leaflet.css';
import './ruavo-dark-theme.css';
import { AuthProvider } from './contexts/AuthContext';
import { lazy, Suspense, useEffect, useState } from 'react';
import { AndroidUpdateGate } from './components/AndroidUpdateGate';
import { StartupMap } from './components/StartupMap';
import { isNativeApp } from './services/nativeApp';
import { useMapAppearance } from './hooks/useMapAppearance';
import { applyDocumentTheme } from './services/mapAppearance';

// Do not load the full navigation interface in a production browser.
const App = lazy(() => import('./App.tsx'));
const SharedRoutePage = lazy(() => import('./components/SharedRoutePage'));
// Local browser sessions are still useful for the existing regression suite.
const LocalTestAdminPage = import.meta.env.DEV ? lazy(() => import('./components/admin/AdminPage')) : null;

function AppOnlyPage() {
  return <main className="grid min-h-[100dvh] place-items-center bg-white px-6 py-12 text-center text-slate-900" aria-labelledby="mobile-only-title">
    <div className="w-full max-w-sm">
      <img src="/ruavo-logo.png" alt="RUAVO" width={112} height={112} className="mx-auto mb-6" />
      <h1 id="mobile-only-title" className="text-2xl font-bold">RUAVO é um aplicativo para celular</h1>
      <p className="mt-3 text-sm leading-relaxed text-slate-600">Abra o RUAVO instalado no seu celular para navegar, explorar destinos e planejar suas viagens.</p>
      <p className="mt-5 text-xs text-slate-500">Muito além da rota.</p>
    </div>
  </main>;
}

function AppEntry() {
  const [route, setRoute] = useState(() => ({ path: window.location.pathname, hash: window.location.hash }));
  useEffect(() => {
    const refresh = () => setRoute({ path: window.location.pathname, hash: window.location.hash });
    window.addEventListener('hashchange', refresh);
    window.addEventListener('popstate', refresh);
    return () => { window.removeEventListener('hashchange', refresh); window.removeEventListener('popstate', refresh); };
  }, []);
  const { theme } = useMapAppearance();
  const adminPath = /^\/admin(?:\/|$)/i.test(route.path);
  // The whole app follows Perfil > Aparência; the admin panel keeps its own look.
  useEffect(() => applyDocumentTheme(adminPath ? 'light' : theme), [theme, adminPath]);
  // Native platform detection, not user-agent or viewport width.
  const allowApp = import.meta.env.DEV || isNativeApp();
  if (/^\/admin(?:\/|$)/i.test(route.path)) {
    if (LocalTestAdminPage) return <AuthProvider><Suspense fallback={<p className="p-5">Carregando painel de testes...</p>}><LocalTestAdminPage /></Suspense></AuthProvider>;
    return <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6"><p className="text-slate-700">Página não encontrada.</p></main>;
  }
  if (!allowApp) {
    // Keep existing public share URLs usable as a read-only preview, never
    // mount the traveler account, location or navigation application.
    if (route.hash.startsWith('#roteiro=')) return <Suspense fallback={<p className="p-5">Carregando roteiro...</p>}><SharedRoutePage /></Suspense>;
    return <AppOnlyPage />;
  }
  return <AndroidUpdateGate><AuthProvider>
    {route.hash.startsWith('#roteiro=')
      ? <Suspense fallback={<p className="p-5">Carregando roteiro...</p>}><SharedRoutePage /></Suspense>
      : <Suspense fallback={<StartupMap />}><App /></Suspense>}
  </AuthProvider></AndroidUpdateGate>;
}

createRoot(document.getElementById('root')!).render(<AppEntry />);
