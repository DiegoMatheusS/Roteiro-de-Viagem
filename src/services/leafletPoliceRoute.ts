import L from 'leaflet';
import { POLICE_ROUTE_BLUE, POLICE_ROUTE_RED, type PoliceRoute } from '../types/policeRoute';

export function addLeafletPoliceRoute(map: L.Map, route: PoliceRoute) {
  const paneName = 'police-route';
  const pane = map.getPane(paneName) ?? map.createPane(paneName);
  pane.style.zIndex = '410';
  pane.style.pointerEvents = 'none';
  const blue = L.polyline(route.routePath, { pane: paneName, color: POLICE_ROUTE_BLUE,
    weight: 16, opacity: 1, interactive: false, className: 'rdv-police-route-blue' });
  const red = L.polyline(route.routePath, { pane: paneName, color: POLICE_ROUTE_RED,
    weight: 9, opacity: 1, dashArray: '8 8', lineCap: 'butt', interactive: false, className: 'rdv-police-route-red' });
  const group = L.layerGroup([blue, red,
    L.circleMarker(route.station.coords, { pane: paneName, radius: 7, color: POLICE_ROUTE_BLUE,
      weight: 3, fillColor: POLICE_ROUTE_RED, fillOpacity: 1, interactive: false })
  ]).addTo(map);
  return () => { group.remove(); };
}
