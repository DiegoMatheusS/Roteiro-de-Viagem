import { MUNICIPAL_SEATS } from './municipalityCatalog';
import { normalizeAddressText } from '../src/services/locationSuggestions';
import type { Municipality } from '../src/types/admin';

const states: Record<number, string> = {
  11:'RO',12:'AC',13:'AM',14:'RR',15:'PA',16:'AP',17:'TO',21:'MA',22:'PI',23:'CE',24:'RN',
  25:'PB',26:'PE',27:'AL',28:'SE',29:'BA',31:'MG',32:'ES',33:'RJ',35:'SP',41:'PR',42:'SC',
  43:'RS',50:'MS',51:'MT',52:'GO',53:'DF'
};
const stateCodes = new Set(Object.values(states).map(code => code.toLowerCase()));
const stateNames: Record<string, string> = {
  'rondonia':'RO','acre':'AC','amazonas':'AM','roraima':'RR','para':'PA','amapa':'AP','tocantins':'TO',
  'maranhao':'MA','piaui':'PI','ceara':'CE','rio grande do norte':'RN','paraiba':'PB','pernambuco':'PE',
  'alagoas':'AL','sergipe':'SE','bahia':'BA','minas gerais':'MG','espirito santo':'ES','rio de janeiro':'RJ',
  'sao paulo':'SP','parana':'PR','santa catarina':'SC','rio grande do sul':'RS','mato grosso do sul':'MS',
  'mato grosso':'MT','goias':'GO','distrito federal':'DF'
};

/** "Ouro Preto, MG" / "Ouro Preto, Minas Gerais" -> {name:'ouro preto', uf:'MG'}.
 * Any state works; SP is only a tie-breaker for homonyms, never a filter. */
export function parseMunicipalityQuery(query: string): { name: string; uf?: string } {
  const normalized = normalizeAddressText(query);
  for (const [stateName, uf] of Object.entries(stateNames).sort((a, b) => b[0].length - a[0].length)) {
    if (normalized.endsWith(' ' + stateName)) return { name: normalized.slice(0, -stateName.length - 1), uf };
  }
  const terms = normalized.split(' ');
  if (terms.length > 1 && stateCodes.has(terms.at(-1)!)) return { name: terms.slice(0, -1).join(' '), uf: terms.at(-1)!.toUpperCase() };
  return { name: normalized };
}
const dto = ([code, name, lat, lng]: typeof MUNICIPAL_SEATS[number]): Municipality => ({
  code, name, uf: states[Math.floor(code / 100000)], coords: [lat, lng]
});

export function municipalityByCode(code: number): Municipality | undefined {
  const row = MUNICIPAL_SEATS.find(city => city[0] === code);
  return row && dto(row);
}

/** The ways a typed query can name a city: with the state suffix split off
 * ("Ouro Preto, MG") and, when a suffix was split, the whole text too, since
 * many cities end in a state's name ("Ji-Paraná", "Além Paraíba",
 * "Conceição do Pará"). */
export function municipalityQueryNames(query: string): string[] {
  const parsed = parseMunicipalityQuery(query);
  const whole = normalizeAddressText(query);
  return parsed.uf && whole !== parsed.name ? [parsed.name, whole] : [parsed.name];
}

function searchParsed(name: string, state?: string) {
  const terms = name.split(' ').filter(Boolean);
  if (!state && name.length < 2) return [];
  return MUNICIPAL_SEATS.flatMap(row => {
    if (state && states[Math.floor(row[0] / 100000)].toLowerCase() !== state) return [];
    const normalized = normalizeAddressText(row[1]);
    if (!terms.every(term => normalized.split(' ').some(part => part.startsWith(term)))) return [];
    return [{ row, rank: normalized === name ? 0 : normalized.startsWith(name) ? 1 : 2 }];
  });
}

export function searchMunicipalities(query: string): Municipality[] {
  const parsed = parseMunicipalityQuery(query);
  const matching = searchParsed(parsed.name, parsed.uf?.toLowerCase());
  // The state suffix may be part of the city's own name: also try the whole
  // text, and let an exact whole-name match rank with the exact ones.
  if (parsed.uf) {
    const whole = normalizeAddressText(query);
    for (const item of searchParsed(whole)) {
      const existing = matching.find(entry => entry.row[0] === item.row[0]);
      if (existing) existing.rank = Math.min(existing.rank, item.rank);
      else matching.push(item);
    }
  }
  return matching.sort((a, b) => a.rank - b.rank || a.row[1].localeCompare(b.row[1], 'pt-BR'))
    .slice(0, 12).map(item => dto(item.row));
}
