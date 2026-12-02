import { MUNICIPAL_SEATS } from './municipalityCatalog';
import { normalizeAddressText } from '../src/services/locationSuggestions';
import type { Municipality } from '../src/types/admin';

const states: Record<number, string> = {
  11:'RO',12:'AC',13:'AM',14:'RR',15:'PA',16:'AP',17:'TO',21:'MA',22:'PI',23:'CE',24:'RN',
  25:'PB',26:'PE',27:'AL',28:'SE',29:'BA',31:'MG',32:'ES',33:'RJ',35:'SP',41:'PR',42:'SC',
  43:'RS',50:'MS',51:'MT',52:'GO',53:'DF'
};
const stateCodes = new Set(Object.values(states).map(code => code.toLowerCase()));
const dto = ([code, name, lat, lng]: typeof MUNICIPAL_SEATS[number]): Municipality => ({
  code, name, uf: states[Math.floor(code / 100000)], coords: [lat, lng]
});

export function municipalityByCode(code: number): Municipality | undefined {
  const row = MUNICIPAL_SEATS.find(city => city[0] === code);
  return row && dto(row);
}

export function searchMunicipalities(query: string): Municipality[] {
  const terms = normalizeAddressText(query).split(' ');
  const state = stateCodes.has(terms.at(-1)!) ? terms.pop() : undefined;
  const name = terms.join(' ');
  if (!state && name.length < 2) return [];
  const matching = MUNICIPAL_SEATS.flatMap(row => {
    if (state && states[Math.floor(row[0] / 100000)].toLowerCase() !== state) return [];
    const normalized = normalizeAddressText(row[1]);
    if (!terms.every(term => normalized.split(' ').some(part => part.startsWith(term)))) return [];
    return [{ row, rank: normalized === name ? 0 : normalized.startsWith(name) ? 1 : 2 }];
  });
  return matching.sort((a, b) => a.rank - b.rank || a.row[1].localeCompare(b.row[1], 'pt-BR'))
    .slice(0, 12).map(item => dto(item.row));
}
