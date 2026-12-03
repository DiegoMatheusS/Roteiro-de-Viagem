import { createRoot } from 'react-dom/client';
import { AuthProvider } from './contexts/AuthContext';
import AdminPage from './components/admin/AdminPage';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import './index.css';

// Entrada exclusiva do painel. Nao importa o app publico ou a navegacao de viagens.
createRoot(document.getElementById('root')!).render(
  <AuthProvider adminOnly>
    <AdminPage standalone />
  </AuthProvider>
);
