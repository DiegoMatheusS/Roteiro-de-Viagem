import {createHash} from 'node:crypto';
import {DOMParser} from '@xmldom/xmldom';
import type {OfficialRadarSource} from '../src/types/roadAlerts';
import {boundedRadarBytes} from './radarDownloads';

export const OFFICIAL_RADAR_SOURCES = ['der-sp', 'dnit', 'antt', 'prf'] as const;
const DER_XML = 'https://dersp.der.sp.gov.br/Upload/XML/radares.xml';
const DNIT_EQUIPMENT = 'https://servicos.dnit.gov.br/services-sior/portal-multas/pncv/equipamentos';
const ANTT_CATALOG = 'https://dados.antt.gov.br/api/3/action/package_show?id=radar';
const ANTT_FALLBACK = 'https://dados.antt.gov.br/dataset/79d287f4-f5ca-4385-a17c-f61f53831f17/resource/81c5895f-7e59-4397-ad25-43c87d3acef5/download/dados-dos-radares10_2026.json';
// Public data feed consumed by the fixed-camera map linked by the PRF.
const PRF_FIXED = 'https://script.google.com/macros/s/AKfycbwnuoKDXO_3-d5hp-FSLBDRxZQhsC-WHTPIEKthAUNEDA6xsWH6EWZiE6HDz2vDZQOS2g/exec';
const MAX_DOWNLOAD = 8 * 1024 * 1024;

export interface OfficialRadar {
  id: string;
  lat: number;
  lng: number;
  active: boolean;
  limit: number | null;
  direction: number | null;
  directionLabel: string | null;
  road: string | null;
  km: number | null;
}

const asRecord = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : null;
const field = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
const normalized = (value: unknown) => field(value).normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();

function decimal(value: unknown, min: number, max: number) {
  const text = field(value).replace(',', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return number >= min && number <= max ? number : null;
}

const cardinal: Record<string, [number, string]> = {
  N: [0, 'Norte'], NORTE: [0, 'Norte'], L: [90, 'Leste'], LESTE: [90, 'Leste'],
  S: [180, 'Sul'], SUL: [180, 'Sul'], O: [270, 'Oeste'], OESTE: [270, 'Oeste']
};
function directionFrom(value: unknown): [number | null, string | null] {
  const key = normalized(value);
  if (cardinal[key]) return cardinal[key];
  if (key === 'CRESCENTE') return [null, 'Crescente'];
  if (key === 'DECRESCENTE') return [null, 'Decrescente'];
  if (/^(AMBOS|CRESCENTE\s*[/E-]\s*DECRESCENTE|NORTE E SUL|LESTE E OESTE)$/.test(key))
    return [null, 'Ambos os sentidos'];
  return [null, null];
}

function federalRoad(value: unknown) {
  const code = normalized(value).match(/^(?:BR[- ]*)?(\d{1,3})$/)?.[1];
  return code ? `BR-${code.padStart(3, '0')}` : '';
}

function camera(source: OfficialRadarSource, key: string, point: readonly unknown[], active: boolean,
  limit: unknown, sense: unknown, road: string, km: unknown): OfficialRadar | null {
  const lat = decimal(point[0], -35, 6), lng = decimal(point[1], -75, -32);
  if (!key || lat == null || lng == null) return null;
  const [direction, directionLabel] = directionFrom(sense);
  const id = `${source}:${createHash('sha256').update(key).digest('hex').slice(0,24)}`;
  return {id, lat, lng, active, limit:decimal(limit, 1, 300), direction, directionLabel,
    road:road.slice(0, 40) || null, km:decimal(km, 0, 10000)};
}

function rows(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50000)
    throw new Error('Lista oficial de radares inválida.');
  return value;
}

function parseDer(xml: string): Array<OfficialRadar | null> {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Declaração XML inesperada nos radares do DER-SP.');
  const doc = new DOMParser({onError: (level, message) => { if (level !== 'warning') throw new Error(message); }})
    .parseFromString(xml, 'application/xml');
  const records = Array.from(doc.getElementsByTagName('radares'));
  rows(records);
  return records.map(record => {
    const get = (name: string) => record.getElementsByTagName(name).item(0)?.textContent?.trim() || '';
    const type = normalized(get('TipoRadar')), state = get('trc_em_operacao');
    if (!['CONTROLADOR', 'REDUTOR'].includes(type) || !['true', 'false'].includes(state)) return null;
    const limit = get('rad_vel_regul').match(/^\d{1,3}(?=\s*[/]|\s*km\/h|$)/i)?.[0];
    const road = normalized(get('Rodovia')).replace(/^SP\s+(\d)/, 'SP-$1');
    return camera('der-sp', get('RAD_CODIGO'), [get('Latitude'), get('Longitude')],
      state === 'true' && normalized(get('rad_ativo')) === 'ATIVO', limit, get('Orientacao'), road, get('KmInicial'));
  });
}

function parseDnit(value: unknown): Array<OfficialRadar | null> {
  const collection = asRecord(value);
  if (collection?.type !== 'FeatureCollection') throw new Error('Mapa de radares do DNIT inválido.');
  return rows(collection.features).map(row => {
    const feature = asRecord(row), p = asRecord(feature?.properties), geometry = asRecord(feature?.geometry);
    if (geometry?.type !== 'Point' || !Array.isArray(geometry.coordinates) || !p || ![1, 2, 3, 4].includes(Number(p.tipo))) return null;
    const [lng, lat] = geometry.coordinates;
    // The DNIT portal lists equipment in operation. Its public response omits speed and direction.
    return camera('dnit', field(p.codigo), [lat, lng], true, null, null, federalRoad(p.rodovia), p.km);
  });
}

function parsePrf(value: unknown): Array<OfficialRadar | null> {
  return rows(asRecord(value)?.records).map(row => {
    const p = asRecord(row), status = normalized(p?.ESTADO), type = normalized(p?.['TIPO EQUIPAMENTO']);
    if (!p || !status || !['CONTROLADOR', 'REDUTOR'].includes(type) || !field(p.IDENTIFICADOR)) return null;
    const key = JSON.stringify([normalized(p.CONCESSIONÁRIA), field(p.IDENTIFICADOR)]);
    return camera('prf', key, [p.LATITUDE, p.LONGITUDE], status === 'ATIVO', p['VELOCIDADE LEVE'],
      p.SENTIDO, federalRoad(p.BR), p.LOCAL);
  });
}

function parseAntt(value: unknown): Array<OfficialRadar | null> {
  const envelope = asRecord(value);
  return rows(Array.isArray(value) ? value : envelope?.records ?? envelope?.data ?? asRecord(envelope?.result)?.records).map(row => {
    const p = asRecord(row), status = normalized(p?.situacao), type = normalized(p?.tipo_de_radar);
    if (!p || !['ATIVO', 'INATIVO'].includes(status) || !['CONTROLADOR', 'REDUTOR'].includes(type)) return null;
    const road = federalRoad(p.rodovia);
    if (!road) return null;
    const key = JSON.stringify([road, normalized(p.uf), decimal(p.km_m, 0, 10000), normalized(p.sentido),
      normalized(p.tipo_de_pista), decimal(p.latitude, -35, 6), decimal(p.longitude, -75, -32)]);
    return camera('antt', key, [p.latitude, p.longitude], status === 'ATIVO', p.velocidade_leve,
      p.sentido, road, p.km_m);
  });
}

function validated(candidates: Array<OfficialRadar | null>) {
  const records = new Map<string, OfficialRadar>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const previous = records.get(candidate.id);
    if (!previous || previous.active && !candidate.active) records.set(candidate.id, candidate);
  }
  if (!records.size) throw new Error('A fonte oficial não entregou radares válidos.');
  return [...records.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function anttFile(catalog: unknown) {
  const resources = asRecord(asRecord(catalog)?.result)?.resources;
  if (!Array.isArray(resources)) throw new Error('Catálogo da ANTT inválido.');
  const releases = resources.flatMap(resource => {
    const p = asRecord(resource);
    if (normalized(p?.format) !== 'JSON') return [];
    let url: URL;
    try { url = new URL(field(p?.url)); } catch { return []; }
    const period = url.pathname.match(/\/download\/dados-dos-radares(\d{1,2})_(\d{4})\.json$/i);
    if (url.origin !== 'https://dados.antt.gov.br' || url.username || url.password || !period) return [];
    return [{url:url.href, period:Number(period[2]) * 100 + Number(period[1]), date:field(p?.last_modified)}];
  }).sort((a, b) => b.period - a.period);
  if (!releases.length) throw new Error('Arquivo de radares da ANTT indisponível.');
  return releases[0];
}

export async function fetchOfficialRadars(source: OfficialRadarSource, fetcher: typeof fetch, signal: AbortSignal) {
  const request = async (url: string, accept = 'application/json') => {
    const response = await fetcher(url, {headers:{Accept:accept, 'User-Agent':'RUAVO-Radar-Sync'},
      signal:AbortSignal.any([signal, AbortSignal.timeout(45000)])});
    return {text:(await boundedRadarBytes(response, MAX_DOWNLOAD)).toString('utf8').replace(/^\uFEFF/, ''),
      date:response.headers.get('last-modified')};
  };
  if (source === 'der-sp') {
    const {text, date} = await request(DER_XML, 'application/xml, text/xml');
    return {records:validated(parseDer(text)), date};
  }
  if (source === 'dnit' || source === 'prf') {
    const {text, date} = await request(source === 'dnit' ? DNIT_EQUIPMENT : PRF_FIXED);
    const value: unknown = JSON.parse(text);
    return {records:validated(source === 'dnit' ? parseDnit(value) : parsePrf(value)), date};
  }
  let file = {url:ANTT_FALLBACK, date:'2026-11-03'};
  try { file = anttFile(JSON.parse((await request(ANTT_CATALOG)).text)); }
  catch { if (signal.aborted) signal.throwIfAborted(); }
  const {text, date} = await request(file.url);
  return {records:validated(parseAntt(JSON.parse(text))), date:file.date || date};
}
