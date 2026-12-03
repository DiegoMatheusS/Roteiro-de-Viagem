import type { FeatureCollection, LineString } from 'geojson';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { roadClosureState, type RoadClosure } from './roadClosures';

const SOURCE = 'ruavo-road-closures';
export const ROAD_CLOSURE_ORANGE_LAYER = 'ruavo-road-closures-orange';
export const ROAD_CLOSURE_WHITE_LAYER = 'ruavo-road-closures-white';
export const ROAD_CLOSURE_ORANGE = '#f97316';
export const ROAD_CLOSURE_WHITE = '#ffffff';
export const ROAD_CLOSURE_WIDTH = 8;

export function updateMapLibreRoadClosures(map: MapLibreMap, closures: readonly RoadClosure[]) {
  const data: FeatureCollection<LineString, { id: string; opacity: number }> = {
    type: 'FeatureCollection',
    features: closures.flatMap(closure => {
      const state = roadClosureState(closure);
      if (state === 'expired') return [];
      return [{
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: closure.path.map(([lat, lon]) => [lon, lat]) },
        properties: { id: closure.id, opacity: state === 'scheduled' ? 0.56 : 1 }
      }];
    })
  };
  const source = map.getSource<GeoJSONSource>(SOURCE);
  if (source) source.setData(data);
  else {
    if (!data.features.length) return;
    map.addSource(SOURCE, { type: 'geojson', data, attribution: '© TomTom' });
  }
  if (!map.getLayer(ROAD_CLOSURE_ORANGE_LAYER)) {
    map.addLayer({ id: ROAD_CLOSURE_ORANGE_LAYER, type: 'line', source: SOURCE,
      paint: { 'line-color': ROAD_CLOSURE_ORANGE, 'line-width': ROAD_CLOSURE_WIDTH, 'line-opacity': ['get', 'opacity'] } });
  }
  if (!map.getLayer(ROAD_CLOSURE_WHITE_LAYER)) {
    map.addLayer({ id: ROAD_CLOSURE_WHITE_LAYER, type: 'line', source: SOURCE,
      paint: { 'line-color': ROAD_CLOSURE_WHITE, 'line-width': ROAD_CLOSURE_WIDTH,
        'line-opacity': ['get', 'opacity'], 'line-dasharray': [1.25, 1.25] } });
  }
}

export function roadClosurePopupContent(closure: RoadClosure) {
  const content = document.createElement('div');
  content.className = 'min-w-[135px] max-w-[220px] space-y-1 p-1 pr-3 text-xs text-slate-800';
  const title = document.createElement('strong');
  title.className = 'block text-sm text-orange-800';
  title.textContent = roadClosureState(closure) === 'scheduled' ? 'Interdição programada' : 'Via interditada';
  content.append(title);
  if (closure.title) {
    const heading = document.createElement('p');
    heading.textContent = closure.title;
    content.append(heading);
  }
  const format = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  for (const [date, label] of [[closure.startsAt, 'Início'], [closure.endsAt, 'Término']]) {
    if (!date) continue;
    const text = document.createElement('p');
    text.textContent = `${label} · ${format.format(new Date(date))}`;
    content.append(text);
  }
  const source = document.createElement('small');
  source.className = 'text-slate-500';
  source.textContent = '© TomTom';
  content.append(source);
  return content;
}
