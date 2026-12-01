import { runTransaction, type FuelDatabase } from './database';
import type { Place } from '../src/types/admin';
import { normalizeAddressText } from '../src/services/locationSuggestions';

type DestinationRow = Pick<Place, 'id' | 'name' | 'kind' | 'lat' | 'lng' | 'address' | 'sourceUrl' | 'tourismPurpose'>;
const saoTome = 'São Tomé das Letras, MG';
const destinations: DestinationRow[] = [
  { id: 'ibge:3165206', name: 'São Tomé das Letras', kind: 'city', lat: -21.7218272, lng: -44.9849435,
    address: saoTome, sourceUrl: 'https://www.openstreetmap.org/node/246671431', tourismPurpose: 'vacation' },
  { id: 'ibge:3514809', name: 'Eldorado', kind: 'city', lat: -24.522583, lng: -48.1093489,
    address: 'Eldorado, SP', sourceUrl: 'https://www.openstreetmap.org/node/415523659', tourismPurpose: 'vacation' },
  { id: 'curated:hotel-dos-sonhos-sao-tome', name: 'Hotel dos Sonhos', kind: 'hotel', lat: -21.719407, lng: -44.983853,
    address: `Rua Prefeito Elias Silva Guedes, 115, ${saoTome}`, sourceUrl: 'https://www.ehotelsreviews.com/hotel-dos-sonhos-420899-pt' },
  { id: 'curated:hotel-chao-mineiro-sao-tome', name: 'Hotel Chão Mineiro', kind: 'hotel', lat: -21.721944, lng: -44.983644,
    address: `Rua Gabriel Luiz Alves, 80, ${saoTome}`, sourceUrl: 'https://www.ehotelsreviews.com/hotel-chao-mineiro-5399305-pt' },
  { id: 'osm:node:11146016105', name: 'Pousada Renascer', kind: 'inn', lat: -21.7207453, lng: -44.9838151,
    address: saoTome, sourceUrl: 'https://www.openstreetmap.org/node/11146016105' },
  { id: 'osm:way:940592568', name: 'Pousada Flor de Cactus', kind: 'inn', lat: -21.7217768, lng: -44.984456,
    address: `Rua José Cristiano Alves, 85, ${saoTome}`, sourceUrl: 'https://www.openstreetmap.org/way/940592568' },
  { id: 'osm:node:13650332601', name: 'Auto Posto São Thomé', kind: 'fuel', lat: -21.7200867, lng: -44.9832655,
    address: `Avenida Nossa Senhora do Rosário, ${saoTome}`, sourceUrl: 'https://www.openstreetmap.org/node/13650332601' },
  { id: 'osm:way:1029687111', name: 'Auto Posto Nova Era', kind: 'fuel', lat: -21.7181057, lng: -44.9820996,
    address: saoTome, sourceUrl: 'https://www.openstreetmap.org/way/1029687111' }
];

export function seedCuratedDestinations(db: FuelDatabase) {
  const nearby = db.prepare('SELECT name FROM stations WHERE kind=? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?');
  const insert = db.prepare(`INSERT INTO stations(id,name,kind,lat,lng,address,source_url,map_updated_at,managed,tourism_purpose)
    VALUES(?,?,?,?,?,?,?,?,1,?) ON CONFLICT(id) DO NOTHING`);
  const stamp = new Date().toISOString();
  runTransaction(db, () => {
    for (const place of destinations) {
      const name = normalizeAddressText(place.name);
      const existing = nearby.all(place.kind, place.lat - .0004, place.lat + .0004, place.lng - .0004, place.lng + .0004);
      if (existing.some(row => normalizeAddressText(row.name as string) === name)) continue;
      insert.run(place.id, place.name, place.kind, place.lat, place.lng, place.address, place.sourceUrl, stamp, place.tourismPurpose ?? '');
    }
  });
}
