import type { Express } from 'express';
import type { FuelDatabase } from './db';
import { clientIp, ApiError, asyncRoute, validate, now, auth, user } from './http';
import { validateCoordinates, nearbyPlaceRows, roadRoute, roadRoutingPath, osrmExclude, parseRouteAvoid, type MapFetch, type Coordinates } from './maps';
import { fetchRouting } from './routing';
import { navigationRoadRoute, parseOriginBearing, privateRoadRoute } from './routeCache';
import { avoidClosedRoads, closedRoadError, type RoadClosureService } from './roadClosures';
import { findBlockingRoadClosure } from '../src/services/roadClosures';
import { distanceBetweenKm } from '../src/services/gpsTracking';
import { PASS_THROUGH_KINDS, SCENIC_KINDS, acceptableDetour, rankScenicCandidates, scenicChoiceKind } from './scenicRoute';
import { liveTrafficSeconds } from './routeTraffic';
import { sampleRoutePath, type LocationSelection, type MandatoryStop, type SuggestedStop } from '../src/types/itinerary';

const locationDto = (row: any): LocationSelection => ({ id: row.id, name: row.name, address: row.address, coords: [row.lat, row.lng], sourceUrl: row.source_url, category: row.category || row.kind });
export function registerItineraryRoutes(app: Express, options: { db: FuelDatabase; mapFetch?: MapFetch; roadClosures: RoadClosureService; limit: (key: string, max: number, window: number) => void; trafficKey?: () => string }) {
  const { db, limit, roadClosures } = options;
  const mapFetch = options.mapFetch || fetch;
  const trafficKeyOf = options.trafficKey || (() => process.env.TOMTOM_TRAFFIC_API_KEY || '');
  const findLocation = (id: unknown) => {
    if (typeof id !== 'string' || id.length > 150) throw new ApiError('Escolha uma localização real na busca.');
    const place = db.prepare('SELECT * FROM stations WHERE id=?').get(id) as any;
    if (place && !place.active) throw new ApiError('Um estabelecimento escolhido foi retirado do mapa. Edite essa parada.');
    // Parada de rota de férias sem lugar cadastrado (cidade/ponto do admin)
    // também é destino válido do itinerário. Vale mesmo com a rota
    // despublicada: a parada é só cidade/coordenada, e viagem já salva ou
    // compartilhada com ela continua abrindo.
    const vacationStop = id.startsWith('vacation-stop:')
      ? db.prepare(`SELECT id,name,address,lat,lng,'' AS source_url,'city' AS category
          FROM vacation_route_stops WHERE id=?`).get(id) : undefined;
    const row = place || vacationStop || db.prepare('SELECT * FROM locations WHERE id=?').get(id) || db.prepare('SELECT * FROM address_index WHERE id=?').get(id);
    if (!row) throw new ApiError('Localização não encontrada. Pesquise e selecione novamente.');
    return locationDto(row);
  };
  // Only explicitly selected, provider-verified places are saved; never keep raw text searches or GPS history.
  app.post('/api/me/locations', auth, (req, res) => {
    const owner = user(res).id;
    limit(`save-location:${owner}`, 30, 60000);
    const selection = findLocation(req.body?.locationId);
    if (!selection.id || !selection.coords) throw new ApiError('Selecione um local verificado.');
    db.prepare(`INSERT INTO user_saved_locations
      (user_id,location_id,name,address,lat,lng,source_url,category,saved_at)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id,location_id) DO UPDATE SET
        name=excluded.name,address=excluded.address,lat=excluded.lat,lng=excluded.lng,
        source_url=excluded.source_url,category=excluded.category,saved_at=excluded.saved_at`)
      .run(owner, selection.id, selection.name, selection.address || '',
        selection.coords[0], selection.coords[1], selection.sourceUrl || '',
        selection.category || '', now());
    db.prepare(`DELETE FROM user_saved_locations WHERE user_id=? AND location_id NOT IN
      (SELECT location_id FROM user_saved_locations WHERE user_id=? ORDER BY saved_at DESC LIMIT 50)`)
      .run(owner, owner);
    res.status(201).json({ saved: true });
  });
  app.get('/api/me/locations', auth, (_req, res) => {
    const rows = db.prepare('SELECT * FROM user_saved_locations WHERE user_id=? ORDER BY saved_at DESC LIMIT 50')
      .all(user(res).id) as any[];
    res.json({ results: rows.map(locationDto) });
  });
  app.delete('/api/me/locations/:id', auth, (req, res) => {
    if (req.params.id.length > 100) throw new ApiError('Local inválido.');
    db.prepare('DELETE FROM user_saved_locations WHERE user_id=? AND location_id=?')
      .run(user(res).id, req.params.id);
    res.json({ ok: true });
  });
  app.delete('/api/me/locations', auth, (_req, res) => {
    db.prepare('DELETE FROM user_saved_locations WHERE user_id=?').run(user(res).id);
    res.json({ ok: true });
  });
  // Alternativas reais: as opções exibidas usam geometrias independentes do OSRM.
  // Sem API de tráfego, não atribuímos congestionamento a qualquer trajeto.
  app.post('/api/routes/alternatives', asyncRoute(async (req, res) => {
    limit(`alternatives:${clientIp(req)}`, 20, 60000);
    const origin = validate(() => validateCoordinates([req.body?.originCoords]))[0];
    const destination = validate(() => validateCoordinates([req.body?.destinationCoords]))[0];
    const path = `${roadRoutingPath('route', [origin, destination])}?overview=full&geometries=geojson&steps=true&alternatives=true`;
    // Preferências de rota (evitar pedágios/rodovias). Se o roteador não conseguir
    // atendê-las, a rota normal é usada e a resposta avisa com avoidApplied=false.
    let avoid = parseRouteAvoid(req.body?.avoid);
    const requestRoutes = async (exclude: string) => {
      const response = await fetchRouting(path + exclude, mapFetch, {signal:AbortSignal.timeout(18000)});
      if (!response.ok) throw new Error('Serviço de rotas indisponível.');
      const body = await response.json() as any;
      if (body?.code !== 'Ok' || !Array.isArray(body.routes) || !body.routes.length) throw new Error('Sem rotas verificadas.');
      return body;
    };
    let payload: any;
    const exclude = osrmExclude(avoid);
    try {
      try { payload = await requestRoutes(exclude); }
      catch (error) { if (!exclude) throw error; avoid = {}; payload = await requestRoutes(''); }
    } catch { throw new ApiError('Não foi possível consultar rotas rodoviárias agora.', 503); }
    const avoidRequested = Boolean(exclude);
    const avoidApplied = Boolean(osrmExclude(avoid));
    const routes = payload.routes
      .filter((route: any) => Number.isFinite(route?.duration) && Number.isFinite(route.distance))
      .sort((a: any, b: any) => a.duration - b.duration).slice(0, 4)
      .flatMap((route: any) => {
        const coords = route.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2 || coords.some((pair: any) =>
          !Array.isArray(pair) || !Number.isFinite(pair[0]) || Math.abs(pair[0]) > 180 ||
          !Number.isFinite(pair[1]) || Math.abs(pair[1]) > 90)) return [];
        return [{ route, geometry: coords.map((pair: number[]) => [pair[1], pair[0]] as Coordinates) }];
      }) as { route: any; geometry: Coordinates[] }[];
    const closures = await roadClosures.alongRoutes(routes.map(candidate => candidate.geometry));
    let blocked = false;
    const options: any[] = [];
    const addOption = (route: any, geometry: Coordinates[], kind: 'fast' | 'alternative') => {
      if (findBlockingRoadClosure(geometry, closures)) {
        blocked = true;
        return;
      }
      const routePath = sampleRoutePath(geometry, 2500);
      const signature = [routePath[Math.floor(routePath.length / 3)],routePath[Math.floor(routePath.length * 2 / 3)]].map(point => point.map(v=>v.toFixed(3)).join(':')).join('|');
      if (options.some(opt => opt.signature === signature)) return;
      let progress = 0;
      const routeSteps = (route.legs || []).flatMap((leg:any) => Array.isArray(leg.steps) ? leg.steps : [])
        .map((step:any) => {
          const distanceFromStartKm = progress / 1000;
          progress += Number.isFinite(step.distance) ? step.distance : 0;
          const point = step.maneuver?.location;
          return Array.isArray(point) && point.length >= 2 && point.every(Number.isFinite)
            ? { coords:[point[1],point[0]], distanceFromStartKm, type:String(step.maneuver?.type || ''),
                modifier:String(step.maneuver?.modifier || ''),
                ...(Number.isInteger(step.maneuver?.exit) && step.maneuver.exit > 0 && step.maneuver.exit < 20 ? { exit:step.maneuver.exit } : {}),
                name:String(step.name || '').slice(0,120) } : null;
        }).filter(Boolean);
      options.push({ id:`option-${options.length+1}`, kind, distanceKm:Number((route.distance/1000).toFixed(2)),
        durationMinutes:Math.ceil(route.duration/60), routePath, routeSteps,
        trafficStatus:'unavailable', tollStatus:'unchecked', signature });
    };
    for (const { route, geometry } of routes) addOption(route, geometry, options.length === 0 ? 'fast' : 'alternative');
    if (!options.length && blocked) throw closedRoadError();
    // With live traffic (TomTom key configured), the "fast" route is the one
    // with the shortest travel time in current traffic. Without it, OSRM's
    // own estimate (distance and road speeds) decides, as before.
    let trafficDataAvailable = false;
    const traffic = await liveTrafficSeconds(options.map(option => option.routePath), mapFetch,
      (trafficKeyOf() || '').trim());
    if (traffic) {
      trafficDataAvailable = true;
      options.forEach((option, index) => {
        const live = Math.ceil(traffic[index] / 60);
        option.trafficDelayMinutes = Math.max(0, live - option.durationMinutes);
        option.durationMinutes = live;
        option.trafficStatus = 'live';
      });
      options.sort((a, b) => a.durationMinutes - b.durationMinutes || a.distanceKm - b.distanceKm);
      options.forEach((option, index) => { option.kind = index === 0 ? 'fast' : 'alternative'; });
    }
    // Rolê prioriza experiências reais: buscar atrações próximas ao trajeto rodoviário,
    // não apenas no ponto médio (que pode estar longe de vias acessíveis).
    if (options.length && distanceBetweenKm(origin,destination) > 1.5) {
      const pathSamples = sampleRoutePath(options[0].routePath, 9);
      const latitudeRange = pathSamples.map(point=>point[0]);
      const longitudeRange = pathSamples.map(point=>point[1]);
      const indexed = db.prepare(`SELECT name,lat,lng,category AS kind FROM locations
        WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? LIMIT 300`)
        .all(Math.min(...latitudeRange)-0.09,Math.max(...latitudeRange)+0.09,
          Math.min(...longitudeRange)-0.10,Math.max(...longitudeRange)+0.10) as any[];
      const nearby = [...nearbyPlaceRows(db, pathSamples, 8), ...indexed]
        .filter((p:any) => SCENIC_KINDS.has(p.kind) && Number.isFinite(p.lat) && Number.isFinite(p.lng)
          && p.name && distanceBetweenKm(origin,[p.lat,p.lng])>0.35
          && distanceBetweenKm(destination,[p.lat,p.lng])>0.35);
      const distanceToRoute = (poi:any) => Math.min(...pathSamples.map(point=>distanceBetweenKm(point,[poi.lat,poi.lng])));
      const candidates = rankScenicCandidates(nearby, distanceToRoute);
      // No máximo duas consultas: nem uma rota fictícia nem centenas de chamadas ao OSRM.
      let scenicAdded=0,attempted=0;
      for (const poi of candidates) {
        if (scenicAdded>=2 || attempted>=3) break;
        attempted++;
        try {
          const scenic = await roadRoute([origin,[poi.lat,poi.lng],destination],mapFetch,true,{avoid:avoidApplied?avoid:undefined});
          if (scenic.avoidIgnored) continue;
          const durationSeconds = scenic.legsSeconds?.reduce((a,b)=>a+b,0) || 0;
          if (!scenic.geometry || durationSeconds<=0) continue;
          const baseSeconds = routes[0].route.duration;
          // Um passeio aceita desvio, mas não um caminho excessivamente longo.
          if (!acceptableDetour(poi.kind, durationSeconds, baseSeconds))continue;
          if (findBlockingRoadClosure(scenic.geometry, closures) ||
            findBlockingRoadClosure(scenic.geometry, await roadClosures.alongRoutes([scenic.geometry]))) continue;
          const path = sampleRoutePath(scenic.geometry,2500);
          const sampleSignature = (points:Coordinates[]) =>
            [points[Math.floor(points.length/3)],points[Math.floor(points.length*2/3)]]
              .map(point=>point.map(v=>v.toFixed(3)).join(':')).join('|');
          const signature = sampleSignature(path);
          if (options.some(option=>option.signature === signature)) continue;
          const kind = scenicChoiceKind(poi.kind);
          const passThrough = PASS_THROUGH_KINDS.has(poi.kind);
          options.push({
            id:`option-${options.length+1}`,kind,
            distanceKm:Number(scenic.distanceKm.toFixed(2)),
            durationMinutes:Math.ceil(durationSeconds/60),routePath:path,
            routeSteps:scenic.routeSteps || [],
            scenicStop:{name:poi.name,kind:poi.kind,coords:[poi.lat,poi.lng],passThrough,
              extraMinutes:Math.max(0,Math.ceil((durationSeconds-baseSeconds)/60))},
            trafficStatus:'unavailable',tollStatus:'unchecked',signature
          });
          scenicAdded++;
        } catch { /* Sem rota real verificada, não anunciar ponto turístico no trajeto. */ }
      }
    }
    // Diferencial do Rolê: passeio primeiro; caminho rápido apenas como alternativa.
    const roleOrder: Record<string, number> = {panoramic:0,tourist:1,stroll:2,alternative:3,fast:4};
    options.sort((a,b)=>(roleOrder[a.kind]??4)-(roleOrder[b.kind]??4)
      || a.durationMinutes-b.durationMinutes);
    res.json({options:options.map(({signature,...option})=>option),trafficDataAvailable,
      ...(avoidRequested ? { avoidApplied } : {})});
  }));

  app.post('/api/routes/itinerary', asyncRoute(async (req, res) => {
    limit(`itinerary:${clientIp(req)}`, 30, 60000);
    const origin = validate(() => validateCoordinates([req.body.originCoords]))[0];
    const destination = validate(() => validateCoordinates([req.body.destinationCoords]))[0];
    if (!Array.isArray(req.body.manualStops) || req.body.manualStops.length > 12) throw new ApiError('Use até 12 paradas obrigatórias.');
    const stop = (value: any): MandatoryStop => {
      if (!value || typeof value.id !== 'string' || value.id.length > 80 || !Number.isInteger(value.stayMinutes) || value.stayMinutes < 0 || value.stayMinutes > 1440) throw new ApiError('Confira a parada e o tempo de permanência (0 a 1440 minutos).');
      return { id: value.id, location: findLocation(value.locationId), stayMinutes: value.stayMinutes };
    };
    const manualStops = req.body.manualStops.map(stop) as MandatoryStop[];
    if (new Set(manualStops.map(s => s.id)).size !== manualStops.length) throw new ApiError('Cada parada deve ter uma identificação própria.');
    const accepted = req.body.acceptedSuggestions || [];
    if (!Array.isArray(accepted) || accepted.length > 8) throw new ApiError('Use até 8 sugestões aceitas.');
    const acceptedSuggestions = accepted.map((value: any): SuggestedStop => {
      const selected = stop(value);
      if (!Number.isInteger(value.afterIndex) || value.afterIndex < -1 || value.afterIndex >= Math.max(1, manualStops.length)) throw new ApiError('Sequência da sugestão inválida.');
      return { ...selected, afterIndex: value.afterIndex };
    });
    if (new Set([...manualStops, ...acceptedSuggestions].map(stop => stop.id)).size !== manualStops.length + acceptedSuggestions.length) throw new ApiError('Cada parada e sugestão deve ter uma identificação própria.');
    const limits = req.body.limits;
    if (!limits || !['km', 'hours', 'destination'].includes(limits.mode) || limits.mode !== 'destination' && (!Number.isFinite(limits.target) || limits.target <= 0 || limits.target > (limits.mode === 'km' ? 10000 : 168))) throw new ApiError('Confira o limite de distância ou duração.');
    const ordered: (MandatoryStop | SuggestedStop)[] = [];
    ordered.push(...acceptedSuggestions.filter(s => s.afterIndex === -1));
    manualStops.forEach((stop, index) => { ordered.push(stop); ordered.push(...acceptedSuggestions.filter(s => s.afterIndex === index)); });
    if (!manualStops.length) ordered.push(...acceptedSuggestions.filter(s => s.afterIndex === 0));
    const waypoints: Coordinates[] = [origin, ...ordered.map(stop => stop.location.coords!), destination];
    if (req.body.roundTrip === true && distanceBetweenKm(origin, destination) > 0.01) waypoints.push(origin);
    let road;
    const avoid = parseRouteAvoid(req.body.avoid);
    // Recalculation while driving: fastest answer, no cache, no suggestions.
    const navigation = req.body.navigation === true;
    try {
      road = navigation ? await navigationRoadRoute(waypoints, mapFetch, avoid, parseOriginBearing(req.body.originBearing))
        : await privateRoadRoute(db, user(res)?.id, waypoints, mapFetch, true, avoid);
    }
    catch (error) { throw new ApiError((error as Error).message, 503); }
    road = await avoidClosedRoads(road, waypoints, mapFetch, roadClosures, avoid);
    if (!road.legsSeconds) throw new ApiError('O provedor não retornou a duração rodoviária.', 503);
    const drivingMinutes = Math.ceil(road.legsSeconds.reduce((sum, seconds) => sum + seconds, 0) / 60);
    const durationMinutes = drivingMinutes + ordered.reduce((sum, stop) => sum + stop.stayMinutes, 0);
    const exceedsLimit = limits.mode === 'km' && road.distanceKm > limits.target || limits.mode === 'hours' && durationMinutes > limits.target * 60;
    const warnings: string[] = [];
    if (road.stale) warnings.push('Rota recuperada do histórico da sua conta porque o serviço de mapas está indisponível. O percurso pode estar desatualizado; confirme as condições antes de seguir.');
    if (exceedsLimit) warnings.push(`O percurso com as paradas escolhidas exige ${road.distanceKm.toFixed(1)} km e ${durationMinutes} minutos, acima do limite definido. Nenhuma parada obrigatória foi removida.`);
    if (!exceedsLimit && limits.mode === 'km' && road.distanceKm < limits.target * 0.9) warnings.push(`O percurso escolhido usa ${road.distanceKm.toFixed(1)} dos ${limits.target} km desejados. Você pode aceitar sugestões ou adicionar paradas para ampliar o passeio.`);
    const nearPath = navigation ? [] : sampleRoutePath(road.geometry!, 50);
    const included = new Set(ordered.map(stop => stop.location.id));
    const suggestions: SuggestedStop[] = navigation ? [] : nearbyPlaceRows(db, nearPath, 3)
      .filter(place => place.kind !== 'police' && !included.has(place.id)).slice(0, 8).map(place => {
        let closest = 0;
        const base = [origin, ...manualStops.map(stop => stop.location.coords!), destination];
        base.forEach((point, index) => { if (distanceBetweenKm(point, [place.lat, place.lng]) < distanceBetweenKm(base[closest], [place.lat, place.lng])) closest = index; });
        return { id: `suggestion-${place.id}`, location: locationDto(place), stayMinutes: 20, afterIndex: Math.min(Math.max(-1, closest - 1), Math.max(-1, manualStops.length - 1)) };
      });
    res.json({ distanceKm: Number(road.distanceKm.toFixed(2)), drivingMinutes, durationMinutes, routePath: sampleRoutePath(road.geometry!, 2500), routeSteps: road.routeSteps || [], waypoints, manualStops, acceptedSuggestions, suggestions, warnings, exceedsLimit, tollsStatus: 'unknown' });
  }));
}
