import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import postcss from 'postcss';
import { darkColor, darkSelector, darkThemePostcss, darkValue } from '../src/services/darkThemeCss';
import { applyDocumentTheme } from '../src/services/mapAppearance';

test('fundos claros viram superfícies escuras e destaques ficam iguais', () => {
  assert.equal(darkColor('#fff', 'background'), '#1e293b');
  assert.equal(darkColor('#f5f7fa', 'background'), '#121c2c');
  assert.equal(darkColor('#e0e5ec', 'background'), '#334155');
  assert.match(darkColor('#edf2ff', 'background')!, /^hsl\(/);
  assert.equal(darkColor('#175CD3', 'background'), null);
  assert.equal(darkColor('rgba(255,255,255,.64)', 'background'), 'rgba(30,41,59,0.64)');
});

test('texto escuro fica claro; texto branco e cinza claro ficam iguais', () => {
  const ink = darkColor('#253041', 'text')!;
  assert.match(ink, /hsl\(\d+ \d+% (8\d|9\d)%\)/);
  assert.match(darkColor('#245ee9', 'text')!, /74%\)$/);
  assert.equal(darkColor('#fff', 'text'), null);
  assert.equal(darkColor('#cbd5e1', 'text'), null);
});

test('valores compostos trocam só as cores e mantêm o resto', () => {
  assert.equal(darkValue('border', '1px solid #e5e9f0'), '1px solid #334155');
  assert.equal(darkValue('background', '#fff !important'), '#1e293b !important');
  assert.equal(darkValue('box-shadow', '0 1px 6px #10203813'), null);
  assert.equal(darkValue('color', 'var(--role-blue)'), null);
});

test('pinos do mapa e regras já escuras não ganham cópia', () => {
  assert.equal(darkSelector('.maplibregl-marker .pin'), null);
  assert.equal(darkSelector('.x[data-role-theme="dark"] .y'), null);
  assert.equal(darkSelector('.a, .b:hover'), ':root[data-role-theme="dark"] .a,\n:root[data-role-theme="dark"] .b:hover');
  assert.equal(darkSelector(':root'), ':root[data-role-theme="dark"]');
});

test('plugin gera a regra escura logo depois da original, inclusive em @media', async () => {
  const css = '.card{background:#fff;color:#253041;padding:4px}@media(max-width:360px){.chip{border:1px solid #dce4ed}}@keyframes k{from{background:#fff}}';
  const result = await postcss([darkThemePostcss(() => true)]).process(css, { from: '/app/src/role-x.css' });
  assert.match(result.css, /\.card\{background:#fff;color:#253041;padding:4px\}:root\[data-role-theme="dark"\] \.card\{background:#1e293b;color:hsl/);
  assert.doesNotMatch(result.css, /dark"\] \.card\{[^}]*padding/);
  assert.match(result.css, /@media\(max-width:360px\)\{\.chip\{[^}]*\}:root\[data-role-theme="dark"\] \.chip\{border:1px solid #334155\}/);
  assert.doesNotMatch(result.css, /dark"\] from/);
  const skipped = await postcss([darkThemePostcss(() => false)]).process(css, { from: '/app/src/role-x.css' });
  assert.equal(skipped.css, css);
});

test('index.html aplica o tema escuro antes do app carregar', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.indexOf('role:map-appearance:v1'), styles = html.indexOf('/startup.css');
  assert.ok(script > 0 && script < styles, 'script do tema vem antes do CSS de abertura');
  assert.match(fs.readFileSync(new URL('../public/startup.css', import.meta.url), 'utf8'), /data-role-theme="dark"\] \.rdv-startup \{background:#121c2c/);
});

test('applyDocumentTheme marca e desmarca o <html>', () => {
  const attrs = new Map<string, string>();
  const root = { setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k) };
  (globalThis as any).document = { documentElement: root };
  try {
    applyDocumentTheme('dark'); assert.equal(attrs.get('data-role-theme'), 'dark');
    applyDocumentTheme('light'); assert.equal(attrs.has('data-role-theme'), false);
  } finally { delete (globalThis as any).document; }
});
