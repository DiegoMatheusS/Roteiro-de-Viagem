/**
 * Modo escuro automático para as folhas de estilo do app (role-*.css).
 *
 * As telas do RUAVO usam muitas cores fixas em hex. Em vez de manter uma cópia
 * escura de cada regra à mão, este plugin PostCSS lê cada regra e cria a
 * versão escura dela sob `:root[data-role-theme="dark"]`, trocando só as
 * cores: fundos claros viram superfícies escuras, textos escuros viram claros
 * e bordas claras viram bordas escuras. Cores de destaque (botões azuis,
 * texto branco) ficam como estão. Ajustes finos vão em ruavo-dark-theme.css.
 */

type Rgba = { r: number; g: number; b: number; a: number };
type Hsl = { h: number; s: number; l: number };
export type ColorRole = 'background' | 'text' | 'border';

export const DARK_ROOT = ':root[data-role-theme="dark"]';

// Superfícies escuras do app (mesmos tons das telas de navegação).
const SURFACE = '#1e293b';   // folhas, cartões, barras (era branco)
const PAGE = '#121c2c';      // fundo de página e campos embutidos (era cinza bem claro)
const RAISED = '#334155';    // chips, alças e controles (era cinza claro)
const BORDER = '#334155';

function clamp(value: number, min = 0, max = 1) { return Math.min(max, Math.max(min, value)); }

export function parseColor(token: string): Rgba | null {
  const value = token.trim().toLowerCase();
  if (value === 'white') return { r: 255, g: 255, b: 255, a: 1 };
  let match = /^#([0-9a-f]{3,8})$/.exec(value);
  if (match) {
    let hex = match[1];
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map(c => c + c).join('');
    if (hex.length !== 6 && hex.length !== 8) return null;
    const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: hex.length === 8 ? n(6) / 255 : 1 };
  }
  match = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value);
  if (match) {
    const alpha = match[4] === undefined ? 1 : match[4].endsWith('%') ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
    return { r: +match[1], g: +match[2], b: +match[3], a: alpha };
  }
  return null;
}

function toHsl({ r, g, b }: Rgba): Hsl {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > .5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: h * 60, s, l };
}

function hsl(h: number, s: number, l: number, a = 1) {
  const value = `hsl(${Math.round(h)} ${Math.round(clamp(s) * 100)}% ${Math.round(clamp(l) * 100)}%`;
  return a < 1 ? `${value} / ${+a.toFixed(3)})` : `${value})`;
}

function withAlpha(hex: string, a: number) {
  if (a >= 1) return hex;
  const c = parseColor(hex)!;
  return `rgba(${c.r},${c.g},${c.b},${+a.toFixed(3)})`;
}

/** Cor escura equivalente, ou null quando a cor já serve no escuro. */
export function darkColor(token: string, role: ColorRole): string | null {
  const color = parseColor(token);
  if (!color || color.a === 0) return null;
  const { h, s, l } = toHsl(color);
  // Croma (não a saturação HSL, que exagera nos cinzas quase brancos).
  const chroma = (Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b)) / 255;
  const tinted = chroma >= .07;
  if (role === 'background') {
    if (l < .8) return null; // destaque ou já escuro
    // Véus brancos translúcidos sobre o mapa viram véus escuros.
    if (tinted) return hsl(h, Math.min(s, .5), .2, color.a);
    if (l >= .99) return withAlpha(SURFACE, color.a);
    if (l >= .955) return withAlpha(PAGE, color.a);
    return withAlpha(RAISED, color.a);
  }
  if (role === 'border') {
    if (l < .75) return null;
    return tinted ? hsl(h, Math.min(s, .45), .32, color.a) : withAlpha(BORDER, color.a);
  }
  // Texto: tons escuros ficam claros; texto colorido escuro fica mais claro.
  if (chroma >= .3) return l < .6 ? hsl(h, Math.min(s, .9), .74, color.a) : null;
  if (l <= .5) return hsl(h, Math.min(s, .25), Math.min(.94, 1.05 - l * .75), color.a);
  if (l < .62) return hsl(h, Math.min(s, .2), .7, color.a);
  return null;
}

const COLOR_TOKEN = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\bwhite\b/g;

function roleOf(prop: string): ColorRole | null {
  const p = prop.toLowerCase();
  if (p === 'background' || p === 'background-color') return 'background';
  if (p === 'color' || p === '-webkit-text-fill-color' || p === 'caret-color') return 'text';
  if (p === 'border' || /^border(-(top|right|bottom|left|inline|block)(-(start|end))?)?-color$/.test(p) ||
    /^border-(top|right|bottom|left|inline|block)(-(start|end))?$/.test(p) || p === 'outline-color') return 'border';
  return null;
}

/** Troca as cores de um valor CSS; devolve null quando nada muda. */
export function darkValue(prop: string, value: string): string | null {
  const role = roleOf(prop);
  if (!role || /url\(/i.test(value)) return null;
  let changed = false;
  const next = value.replace(COLOR_TOKEN, token => {
    const mapped = darkColor(token, role);
    if (!mapped) return token;
    changed = true;
    return mapped;
  });
  return changed ? next : null;
}

// Pinos e marcadores do mapa ficam como estão: o mapa escuro já está bom.
const SKIP_SELECTOR = /data-role-theme|marker|leaflet|maplibregl|::?-webkit-scrollbar|rdv-startup/i;

export function darkSelector(selector: string): string | null {
  const parts = selector.split(/,(?![^(]*\))/).map(part => part.trim()).filter(Boolean);
  if (!parts.length || parts.some(part => SKIP_SELECTOR.test(part))) return null;
  return parts.map(part => {
    if (part === ':root' || part === 'html') return DARK_ROOT;
    if (/^(:root|html)\b/.test(part)) return part.replace(/^(:root|html)/, DARK_ROOT);
    return `${DARK_ROOT} ${part}`;
  }).join(',\n');
}

type PostcssNode = { type: string; parent?: PostcssNode; name?: string; nodes?: PostcssNode[] } & Record<string, any>;

/** Plugin PostCSS. `include` decide quais arquivos recebem a versão escura. */
export function darkThemePostcss(include: (file: string) => boolean) {
  return {
    postcssPlugin: 'ruavo-dark-theme',
    Once(root: PostcssNode) {
      const file = String(root.source?.input?.file || '');
      if (!include(file)) return;
      const rules: PostcssNode[] = [];
      root.walkRules((rule: PostcssNode) => {
        for (let parent = rule.parent; parent; parent = parent.parent) {
          if (parent.type === 'atrule' && /keyframes$/i.test(parent.name || '')) return;
        }
        rules.push(rule);
      });
      for (const rule of rules) {
        const selector = darkSelector(rule.selector);
        if (!selector) continue;
        const decls: PostcssNode[] = [];
        rule.each((node: PostcssNode) => {
          if (node.type !== 'decl') return;
          const value = darkValue(node.prop, node.value);
          if (value) decls.push(node.clone({ value }));
        });
        if (!decls.length) continue;
        const dark = rule.clone({ selector, nodes: [] });
        decls.forEach(decl => dark.append(decl));
        rule.after(dark);
      }
    }
  };
}
