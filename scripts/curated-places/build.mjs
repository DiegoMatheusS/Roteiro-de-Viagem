// Builds src/catalogs/greaterSpInlandExplore.ts from seed.json.
// Coordinates and free photos come from the Portuguese Wikipedia article of
// each attraction (pageimages only returns freely licensed Commons files), with
// author and licence read from Commons. Entries without coordinates inside the
// state of São Paulo are left out and listed in the report.
// Usage: node scripts/curated-places/build.mjs
import {readFile, writeFile} from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const seed = JSON.parse(await readFile(new URL('scripts/curated-places/seed.json', root), 'utf8'));
const out = new URL('src/catalogs/greaterSpInlandExplore.ts', root);
const reportOut = new URL('scripts/curated-places/report.json', root);
const headers = {'User-Agent': 'RUAVO-catalog-builder/1.0 (open source travel app)'};
const SP_BOUNDS = {south: -25.4, north: -19.7, west: -53.2, east: -44.1};
const BAD_PHOTO = /bandeira|band[_ ]|bras[aã]o|flag|coat[_ ]of[_ ]arms|mapa|map[_ .]|locator|localiza|municip|\.svg$|logo|selo|escudo/i;
const CATEGORY = {city: 'Cidade', museum: 'Cultura', theatre: 'Cultura', historic: 'Cultura', church: 'Cultura', bridge: 'Cultura', tourist_street: 'Cultura', attraction: 'Atração'};

async function api(host, params) {
  const url = `https://${host}/w/api.php?` + new URLSearchParams({format: 'json', formatversion: '2', ...params});
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, {headers});
    if (response.ok) return response.json();
    await new Promise(resolve => setTimeout(resolve, 2000 * (attempt + 1)));
  }
  throw new Error(`Falha em ${host}`);
}

const slug = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const plain = html => String(html || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/\s+/g, ' ').trim();

const pages = new Map();
for (let index = 0; index < seed.places.length; index += 20) {
  const titles = seed.places.slice(index, index + 20).map(place => place.title);
  const data = await api('pt.wikipedia.org', {action: 'query', prop: 'coordinates|pageimages|info', inprop: 'url',
    piprop: 'name', pilicense: 'free', coprimary: 'primary', colimit: 'max', pilimit: 'max', redirects: '1', titles: titles.join('|')});
  const aliases = new Map();
  for (const item of [...(data.query?.normalized || []), ...(data.query?.redirects || [])]) aliases.set(item.from, item.to);
  for (const title of titles) {
    let resolved = title;
    while (aliases.has(resolved)) resolved = aliases.get(resolved);
    pages.set(title, (data.query?.pages || []).find(page => page.title === resolved));
  }
}

const photoNames = [...new Set([...pages.values()].map(page => page?.pageimage).filter(name => name && !BAD_PHOTO.test(name)))];
const photos = new Map();
for (let index = 0; index < photoNames.length; index += 40) {
  const batch = photoNames.slice(index, index + 40);
  const data = await api('commons.wikimedia.org', {action: 'query', prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: '330',
    iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl', titles: batch.map(name => `File:${name}`).join('|')});
  const normalized = new Map((data.query?.normalized || []).map(item => [item.to, item.from]));
  for (const page of data.query?.pages || []) {
    const info = page.imageinfo?.[0];
    if (!info?.thumburl) continue;
    const meta = info.extmetadata || {};
    const license = plain(meta.LicenseShortName?.value);
    if (!/^(CC|Public domain|Dom[ií]nio p[uú]blico|PD)/i.test(license)) continue;
    const key = (normalized.get(page.title) || page.title).replace(/^File:/, '').replace(/^Ficheiro:/, '');
    photos.set(key.replace(/ /g, '_'), {photo: info.thumburl.split('?')[0].replace('https://thumb.wikimedia.org/', 'https://upload.wikimedia.org/'), photoPage: info.descriptionurl,
      photoCredit: `${plain(meta.Artist?.value).slice(0, 80) || 'Wikimedia Commons'} · ${license}`,
      ...(meta.LicenseUrl?.value ? {photoLicense: meta.LicenseUrl.value} : {})});
  }
}

const places = [], skipped = [];
for (const entry of seed.places) {
  const page = pages.get(entry.title);
  const coord = page?.coordinates?.[0];
  if (!page || page.missing || !coord) { skipped.push({title: entry.title, reason: 'sem artigo ou sem coordenadas'}); continue; }
  const {lat, lon} = coord;
  if (lat < SP_BOUNDS.south || lat > SP_BOUNDS.north || lon < SP_BOUNDS.west || lon > SP_BOUNDS.east) {
    skipped.push({title: entry.title, reason: `coordenadas fora de SP (${lat}, ${lon})`}); continue;
  }
  const name = entry.name || page.title.replace(/ \([^)]*\)$/, '');
  const photo = page.pageimage ? photos.get(page.pageimage.replace(/ /g, '_')) : undefined;
  if (!photo) { skipped.push({title: entry.title, reason: "sem foto livre"}); continue; }
  places.push({
    id: `sp-${slug(name)}`, name,
    ...(name !== page.title ? {aliases: [page.title.replace(/ \([^)]*\)$/, '')].filter(alias => alias !== name)} : {}),
    coords: [Number(lat.toFixed(6)), Number(lon.toFixed(6))], kind: entry.kind,
    category: CATEGORY[entry.kind] || 'Natureza', city: entry.city,
    address: entry.kind === 'city' ? `${entry.city}, SP` : `${name}, ${entry.city}, SP`,
    ...(photo || {}), sourceUrl: page.fullurl, coordinateSource: page.fullurl, curated: true,
    ...(entry.purpose ? {tourismPurpose: entry.purpose} : {})
  });
}
for (const place of places) if (place.aliases && !place.aliases.length) delete place.aliases;

const body = `import type {ExplorePlace} from '../types/explore';

// Generated by scripts/curated-places/build.mjs from scripts/curated-places/seed.json.
// Coordinates and photo credits come from each place's Portuguese Wikipedia article
// and Wikimedia Commons, then reviewed by hand (duplicates, flags/logos and credits removed).
export const GREATER_SP_INLAND_EXPLORE_CATALOG: readonly ExplorePlace[] = ${JSON.stringify(places, null, 2)};
`;
await writeFile(out, body);
await writeFile(reportOut, JSON.stringify({generatedAt: new Date().toISOString(), included: places.length,
  withPhoto: places.filter(place => place.photo).length, skipped}, null, 2) + '\n');
console.log(`Incluídos: ${places.length}; com foto: ${places.filter(place => place.photo).length}; fora: ${skipped.length}`);
for (const item of skipped) console.log(`  - ${item.title}: ${item.reason}`);
