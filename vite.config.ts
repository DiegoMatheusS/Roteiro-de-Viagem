import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import {darkThemePostcss} from './src/services/darkThemeCss';

// Telas do app (role-*.css) ganham a versão escura gerada automaticamente.
const appStylesheet = (file: string) => /[\\/]src[\\/]role-(?!map-poi|place-balloon)[\w-]+\.css$/.test(file);

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'API_');
  return {
    plugins: [react(), tailwindcss()],
    css: { postcss: { plugins: [darkThemePostcss(appStylesheet)] } },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      proxy: { '/api': { target: `http://127.0.0.1:${env.API_PORT || process.env.API_PORT || '3001'}`, changeOrigin: false } },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
