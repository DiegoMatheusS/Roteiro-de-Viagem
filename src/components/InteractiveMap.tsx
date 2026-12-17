import {sameMapFocus,type MapFallbackViewport} from '../services/mapFallbackViewport';
import {useMapAppearance} from '../hooks/useMapAppearance';
import {visiblePlacesSignature} from '../services/mapVisiblePlaces';
import type { RouteToll } from '../types/tolls';
import {TILE_PROVIDERS,type MapStyleType} from '../services/mapStyles';
import { TollModal } from './TollModal';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { activeConvoyAlert, convoyAlertBadge } from '../services/convoyAlerts';
import { RouteStop, WeatherPoint, ConvoyParticipant, MeetingPoint, RouteModality } from '../types';
import { Layers, Mountain, Eye, Sparkles } from 'lucide-react';
import { useFuelStations } from '../hooks/useFuelStations';
import { FuelStationModal } from './FuelStationModal';
import { useNearbyPlaces } from '../hooks/useNearbyPlaces';
import { isPolicePlace } from '../services/placeIconKind';
import {mapPlaceViewport,sameMapPlaceQuery,type MapPlaceQuery} from '../services/mapPlaceViewport';
import {mapAreaBounds,mapAreaFitPadding,mergePinnedPlaces,type MapAreaFit} from '../services/mapAreaFit';
import {MAP_PLACES_REFRESH_MS} from '../services/placeRefresh';
import {standaloneVisiblePlaces} from '../services/standaloneVisiblePlaces';
import { PlaceModal } from './PlaceModal';
import { PlaceFeedbackModal } from './PlaceFeedbackModal';
import { createLeafletPlaceMarkerController } from '../services/leafletPlaceMarkers';
import { PLACE_KINDS, type Place } from '../types/admin';
import type { RoadAlert } from '../types/roadAlerts';
import { confirmRoadAlert } from '../hooks/useRoadAlerts';
import {roadAlertTitle} from '../services/roadAlertPresentation';
import {roadAlertLayerPriority} from '../services/roadAlertPriority';
import {useViewportRoadAlerts,type RoadAlertViewport} from '../hooks/useViewportRoadAlerts';
import {MapRoadAlertDialog} from './MapRoadAlertDialog';
import {trackMapBalloon,type MarkerPopupAnchor} from '../services/mapMarkerPopup';
import {mapPositionIsOnHighway,radarAlertsInView,RADAR_MIN_ZOOM} from '../services/mapRadarVisibility';
import {bindMapMarkerActivation} from '../services/mapMarkerActivation';
import { getCurrentDeviceLocation, type DeviceLocation } from '../services/locationService';
import { PriceReminders } from './PriceReminders';
import { mapContributionIcon } from './mapContributionIcon';
import { splitRouteAtPosition } from '../services/routeProgress';
import { updateRoleVectorRoutes, clearRoleVectorRoutes, queryRoleVectorAlternative,ROLE_TRAVELLED_ROUTE_COLOR,ROLE_VIBRANT_ROUTE_COLOR,ROLE_ROUTE_DARK_OUTLINE,SOS_BACKGROUND_ROUTE_OPACITY } from '../services/mapLibreRouteLayers';
import {routeEditPoint} from '../services/mapRouteEditPoint';
import { updateRoleVectorMilestones,clearRoleVectorMilestones } from '../services/mapLibreRouteMilestones';
import {selectRouteMilestones} from '../services/routeMilestones';
import { selectRoleVectorMarkers,validMarkerPosition,type RoleVectorMarker } from '../services/vectorPlaceData';
import { selectVisibleRoadAlerts, createRoadAlertIconElement,roadAlertMarkerChange } from '../services/mapRoadAlerts';
import type {RoadAlertPinController} from '../services/mapLibreRoadAlertMarkers';
import type { NavigationPins, NavigationPinController } from '../services/mapLibreNavigationPins';
import { arrowHeadingStyle } from '../services/gpsHeading';
import { setGpsMarkerState,shouldShowDestinationPin } from '../services/gpsMarkerState';
import {createGpsDisplayMotion} from '../services/gpsDisplayMotion';
import {NAVIGATION_ENTRY_ZOOM, NAVIGATION_ENTRY_MS, createHybridCameraPort, type CameraMode } from '../services/mapCameraController';
import {mapRouteFitKey,shouldFitMapRoute,shouldAutoFitRouteCamera} from '../services/mapRouteFit';
import { bindManualMapZoom } from '../services/mapUserZoomGestures';
import {createNavigationIdleFollow} from '../services/navigationIdleFollow';
import { bindMapResumeRefresh } from '../services/mapResumeRefresh';
import type { TripPinsController } from '../services/mapLibreTripPins';
import type { WeatherPinController } from '../services/mapLibreWeatherPins';
import {visibleRainSamples,weatherDisplayTime} from '../services/vectorWeatherData';
import {rainDropsSvgMarkup,rainDropCoversArrow} from '../services/rainDropMarkers';
import {changedStaticLayers,type StaticLayerInputs} from '../services/mapStaticLayerInvalidation';
import type {RoleMarkerController,RoleMarkerActions} from '../services/mapLibrePlaceMarkers';
import { useViewportRoadClosures } from '../hooks/useViewportRoadClosures';
import { roadClosureState, type RoadClosure } from '../services/roadClosures';
import {
  roadClosurePopupContent, ROAD_CLOSURE_ORANGE, ROAD_CLOSURE_WHITE, ROAD_CLOSURE_WIDTH
} from '../services/mapRoadClosures';
import {MapTrafficControl} from './MapTrafficControl';
import {createLeafletTrafficPort} from '../services/leafletTraffic';
import type { PoliceRoute } from '../types/policeRoute';
import { addLeafletPoliceRoute } from '../services/leafletPoliceRoute';

const EMPTY_ROAD_ALERTS: RoadAlert[] = [];
// Stable defaults prevent a GPS-driven parent render from recreating all map layers.
const EMPTY_ROUTE: [number,number][] = [];
const EMPTY_ALTERNATIVES: {id:string;routePath:[number,number][]}[] = [];
const EMPTY_STOPS: RouteStop[] = [];
const EMPTY_WEATHER: WeatherPoint[] = [];
const EMPTY_TOLLS: RouteToll[] = [];
const EMPTY_CONVOY: ConvoyParticipant[] = [];
const EMPTY_HIGHLIGHT_PLACES: Place[] = [];
const EMPTY_MEETINGS: MeetingPoint[] = [];
export type {MapStyleType} from '../services/mapStyles';
export interface MapVisiblePlace {
  id: string;
  name: string;
  kind: string;
  address: string;
  coords: [number, number];
}

export interface InteractiveMapProps {
  initialStyle?:MapStyleType;
  originCoords?: [number, number];
  destinationCoords?: [number, number];
  originLabel?: string;
  destinationLabel?: string;
  routePath?: [number, number][];
  policeRoute?: PoliceRoute;
  /** Percursos simultâneos; um está selecionado e os demais permanecem clicáveis. */
  routeAlternatives?: {id:string; routePath:[number,number][]}[];
  selectedRouteId?: string;
  onSelectRoute?: (id: string) => void;
  /** Only in previews: tap a route segment to create a draggable handle. */
  onDragWaypoint?: (position:[number,number]) => void;
  routeModality?: RouteModality;
  stops?: RouteStop[];
  weatherPoints?: WeatherPoint[];
  tolls?: RouteToll[];
  tollVehicleType?: 'car' | 'motorcycle';
  showRainLayer?: boolean;
  userLiveCoords?: [number, number];
  priceReminderPosition?: DeviceLocation | null;
  /** Visual reference during signal loss; never a fresh fix for following. */
  userLastKnownCoords?:[number,number];
  userGpsAccuracyMeters?:number;
  /** GPS fix time: compass-only updates reuse the same sample. */
  userGpsTimestamp?:number;
  userHeadingDegrees?: number | null;
  /** Compass for browsing; driving direction follows the road. Native Android only. */
  userDeviceHeadingDegrees?: number | null;
  userSpeedMetersPerSecond?: number | null;
  /** Verified distance to a turn/roundabout/arrival, for native camera assist only. */
  maneuverMeters?: number | null;
  focusedCoords?: [number, number] | null;
  /** Zoom for an explicit focus; navigation and other callers keep their defaults. */
  focusedZoom?:number;
  /** Frame these points once per new key (e.g. Explorar region picker). */
  fitArea?:import('../services/mapAreaFit').MapAreaFit|null;
  /** Places drawn at any zoom, beside those the map loads for its viewport. */
  pinnedPlaces?:Place[];
  convoyParticipants?: ConvoyParticipant[];
  meetingPoints?: MeetingPoint[];
  interactive?: boolean;
  className?: string;
  onSelectCoordinates?: (coords: [number, number], placeName?: string) => void;
  /** Botão Ir inicia uma rota até o marcador selecionado. */
  onGoToPlace?: (place: {id:string;name:string;coords:[number,number]}) => void;
  showFuelStations?: boolean;
  /** Registered places are independent of fuel-station discovery. */
  showPlaces?:boolean;
  /** Explore lists passeios only: police stations stay for SOS and other maps. */
  hidePolicePlaces?:boolean;
  /** Places pinned on purpose (e.g. "Pelo caminho" of a trip), shown even when the
   * viewport query would leave them out, such as OSM fuel stations. */
  highlightPlaces?:Place[];
  /** Explore shows all returned places; other screens keep the overview budget. */
  placeDensityMode?:import('../services/mapIconDensity').MapIconDensity|'all';
  touristHighlights?:boolean;
  navigationMode?: boolean;
  travelledDistanceKm?: number;
  totalRouteKm?: number;
  blueRoute?: boolean;
  roadStyle?: boolean;
  followUser?: boolean;
  /** Camera exploration status, separate from the compass/GPS course indicator. */
  onCameraModeChange?: (mode: CameraMode) => void;
  roadAlerts?: RoadAlert[];
  onRoadAlertUpdated?: () => void;
  onRoadAlertViewportChange?: (viewport:RoadAlertViewport) => void;
  /** Lista apenas marcadores realmente renderizados dentro do viewport do mapa. */
  onVisiblePlacesChange?: (places: MapVisiblePlace[]) => void;
  /** Cada incremento centraliza o mapa no GPS, sem forçar acompanhamento ao arrastar. */
  centerOnUserRequest?: number;
}

export type MapRendererProps = InteractiveMapProps & { roadClosures?: RoadClosure[] };

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

// Mapa claro padrão: MapLibre/OpenFreeMap vetorial com fallback raster OSM sem chave. Satélite e relevo preservados.
// Vibrant modality colors
const MODALITY_COLORS: Record<RouteModality, { primary: string; glow: string; border: string }> = {
  panoramica: { primary: '#059669', glow: '#34d399', border: '#ffffff' }, // Emerald green
  turistica: { primary: '#0284c7', glow: '#7dd3fc', border: '#ffffff' }, // Azul passeio
  gastronomica: { primary: '#ea580c', glow: '#fb923c', border: '#ffffff' }, // Warm orange
  rapida: { primary: '#2563eb', glow: '#60a5fa', border: '#ffffff' }, // Royal blue
  economica: { primary: '#16a34a', glow: '#4ade80', border: '#ffffff' }, // Vibrant green
  equilibrada: { primary: '#0d9488', glow: '#2dd4bf', border: '#ffffff' } // Teal
};

const HybridInteractiveMap: React.FC<MapRendererProps & {resumeViewport?:MapFallbackViewport}> = ({
  resumeViewport,
  roadClosures,
  initialStyle='light',
  originCoords,
  destinationCoords,
  originLabel = 'Origem',
  destinationLabel = 'Destino',
  routePath = EMPTY_ROUTE,
  policeRoute,
  routeAlternatives = EMPTY_ALTERNATIVES,
  selectedRouteId,
  onSelectRoute,
  onDragWaypoint,
  routeModality = 'panoramica',
  stops = EMPTY_STOPS,
  showRainLayer = false,
  weatherPoints = EMPTY_WEATHER,
  tolls = EMPTY_TOLLS,
  tollVehicleType,
  userLiveCoords,
  userLastKnownCoords,
  userGpsAccuracyMeters,
  userGpsTimestamp,
  userHeadingDegrees,
  userDeviceHeadingDegrees,
  userSpeedMetersPerSecond,
  focusedCoords,
  focusedZoom=15,
  fitArea,
  pinnedPlaces,
  convoyParticipants = EMPTY_CONVOY,
  meetingPoints = EMPTY_MEETINGS,
  onSelectCoordinates,
  onGoToPlace,
  showFuelStations = true,
  showPlaces = true,
  hidePolicePlaces = false,
  highlightPlaces = EMPTY_HIGHLIGHT_PLACES,
  placeDensityMode = 'moderate',
  touristHighlights = false,
  navigationMode = false,
  travelledDistanceKm = 0,
  totalRouteKm = 0,
  blueRoute = false,
  roadStyle = false,
  followUser = true,
  onCameraModeChange,
  roadAlerts = EMPTY_ROAD_ALERTS,
  onRoadAlertUpdated,
  onRoadAlertViewportChange,
  onVisiblePlacesChange,
  centerOnUserRequest = 0,
  className = 'w-full h-full'
}) => {
  const markerHeading=userDeviceHeadingDegrees??userHeadingDegrees;
  const markerHeadingSpeed=userDeviceHeadingDegrees==null?userSpeedMetersPerSecond:null;
  const markerCoords=userLiveCoords??userLastKnownCoords;
  const markerStale=!userLiveCoords&&!!userLastKnownCoords;
  const {theme:appearanceTheme}=useMapAppearance();
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const editorMarkerRef=useRef<L.Marker|null>(null);
  const [selectedEditPoint,setSelectedEditPoint]=useState<[number,number]|null>(null);
  const onDragWaypointRef=useRef(onDragWaypoint);
  onDragWaypointRef.current=onDragWaypoint;
  const currentTileLayerRef = useRef<L.Layer | null>(null);
  const vectorMapRef = useRef<MapLibreMap | null>(null);
  const [vectorRoutesReady, setVectorRoutesReady] = useState(false);
  const [vectorRoutePaintReady,setVectorRoutePaintReady]=useState(false);
  const [vectorMilestonesReady,setVectorMilestonesReady]=useState(false);
  const [vectorMarkersReady, setVectorMarkersReady] = useState(false);
  const vectorPlaceControllerRef=useRef<RoleMarkerController|null>(null);
  const [vectorAlertsReady, setVectorAlertsReady] = useState(false);
  const [vectorNavigationReady, setVectorNavigationReady] = useState(false);
  const [vectorTripPinsReady, setVectorTripPinsReady] = useState(false);
  const [vectorWeatherReady,setVectorWeatherReady] = useState(false);
  const vectorWeatherControllerRef=useRef<WeatherPinController|null>(null);
  const weatherInputsRef=useRef({weatherPoints,showRainLayer,position:markerCoords});
  weatherInputsRef.current={weatherPoints,showRainLayer,position:markerCoords};
  const tripPinsControllerRef = useRef<TripPinsController|null>(null);
  const tripPinsDataRef = useRef({stops,meetingPoints,convoyParticipants});
  tripPinsDataRef.current={stops,meetingPoints,convoyParticipants};
  const vectorNavigationController = useRef<NavigationPinController|null>(null);
  const destinationPinVisible=shouldShowDestinationPin(navigationMode,destinationCoords,markerCoords);
  const navigationPinInputs = useRef<NavigationPins>({origin:originCoords,destination:destinationCoords,
    live:markerCoords,liveStale:markerStale,headingDegrees:markerHeading,speedMetersPerSecond:markerHeadingSpeed,originLabel,destinationLabel,navigationMode,roadStyle});
  navigationPinInputs.current={origin:originCoords,destination:destinationCoords,
    live:markerCoords,liveStale:markerStale,liveTimestamp:userGpsTimestamp,liveAccuracyMeters:userGpsAccuracyMeters,
    liveSpeedMetersPerSecond:userSpeedMetersPerSecond,routePath,travelledKm:travelledDistanceKm,totalKm:totalRouteKm,
    headingDegrees:navigationMode?userHeadingDegrees:markerHeading,speedMetersPerSecond:markerHeadingSpeed,
    originLabel,destinationLabel,navigationMode,roadStyle};
  const layersGroupRef = useRef<L.LayerGroup | null>(null);
  const rainLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const refreshRainAvoidanceRef=useRef<(()=>void)|null>(null);
  const roadAlertGroupRef = useRef<L.LayerGroup | null>(null);
  const roadAlertFallbackMarkersRef=useRef<Map<string,{marker:L.Marker;alert:RoadAlert}>>(new Map());
  const vectorRoadAlertControllerRef=useRef<RoadAlertPinController|null>(null);
  const roadAlertInputRef=useRef(EMPTY_ROAD_ALERTS);
  const navigationPinGroupRef = useRef<L.LayerGroup | null>(null);
  const livePinGroupRef = useRef<L.LayerGroup | null>(null);
  const liveFallbackRef = useRef<L.Marker | null>(null);
  const liveMotionRef=useRef<ReturnType<typeof createGpsDisplayMotion>|null>(null);
  // An entry or recenter flight owns the fallback camera until it lands.
  const fallbackCameraBusyUntilRef=useRef(0);
  const followUserRef=useRef(followUser);followUserRef.current=followUser;
  // Leaflet owns this camera: it rides the arrow every display frame while it
  // follows, so a road-locked or coasting arrow never drifts off center.
  const followArrowFrameRef=useRef((point:[number,number])=>{
    const map=mapInstanceRef.current;
    if(!map||!navigationModeRef.current||!followUserRef.current||followSuspendedRef.current||!lastFollowRef.current||
      performance.now()<fallbackCameraBusyUntilRef.current||
      (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches??false))return;
    createHybridCameraPort(map).track!(point);
  });
  const liveFallbackHeadingRef = useRef<number|null>(null);
  const progressGroupRef = useRef<L.LayerGroup | null>(null);
  const milestoneGroupRef=useRef<L.LayerGroup|null>(null);
  const stopPinGroupRef = useRef<L.LayerGroup|null>(null);
  const meetingPinGroupRef = useRef<L.LayerGroup|null>(null);
  const convoyPinGroupRef = useRef<L.LayerGroup|null>(null);
  const convoyFallbackMarkersRef = useRef<Map<string,{marker:L.Marker;signature:string}>>(new Map());
  const followSuspendedRef = useRef(resumeViewport?.mode==='exploring');
  const policeOverviewRef = useRef(false);
  const idleFollowRef=useRef<ReturnType<typeof createNavigationIdleFollow>|null>(null);
  const latestLiveCoords=useRef(userLiveCoords);
  const followRefreshRef=useRef(false);
  latestLiveCoords.current=userLiveCoords;
  const initialFocusRef=useRef(true);
  const cameraModeChangeRef = useRef(onCameraModeChange);
  cameraModeChangeRef.current=onCameraModeChange;
  const navigationModeRef=useRef(navigationMode);
  navigationModeRef.current=navigationMode;
  const selectRouteRef = useRef(onSelectRoute);
  selectRouteRef.current = onSelectRoute;
  const alternativeRouteIdsRef=useRef<ReadonlySet<string>>(new Set());
  alternativeRouteIdsRef.current = !navigationMode && routeAlternatives.length>1
    ? new Set(routeAlternatives.filter(option=>option.id!==selectedRouteId).map(option=>option.id))
    : new Set();
  const fittedGeometryRef=useRef<string|null>(resumeViewport?.fittedRoute??null);
  const previousStaticLayerInputsRef=useRef<StaticLayerInputs|null>(null);
  const lastFollowRef=useRef<[number, number] | null>(resumeViewport?.position??null);
  const lastCenterRequestRef=useRef(resumeViewport?.centerRequest??0);
  const [viewportCenter, setViewportCenter] = useState<[number, number] | null>(null);
  const [placeViewport,setPlaceViewport]=useState<MapPlaceQuery|null>(null);
  const [viewportRevision, setViewportRevision] = useState(0);
  const [radarZoom, setRadarZoom] = useState(false);
  const visibleCallbackRef = useRef(onVisiblePlacesChange);
  visibleCallbackRef.current = onVisiblePlacesChange;
  const visibleKeyRef = useRef('');
  const [hasMapReady, setHasMapReady] = useState(false);
  const trafficPort=useMemo(()=>{
    if(!hasMapReady||!mapInstanceRef.current)return null;
    const port=createLeafletTrafficPort(mapInstanceRef.current);
    return {...port,isMoving:()=>navigationModeRef.current
      ?followSuspendedRef.current&&port.isMoving():port.isMoving()};
  },[hasMapReady]);
  const discoveryPoints = routePath.length ? routePath : originCoords ? [originCoords]
    : viewportCenter ? [viewportCenter] : [];

  const fuel = useFuelStations(discoveryPoints, showFuelStations);
  const nearbyPlaces = useNearbyPlaces(placeViewport?.points||EMPTY_ROUTE,showPlaces&&Boolean(placeViewport),
    placeViewport?.radiusKm??5,{bounds:placeViewport?.bounds,refreshMs:MAP_PLACES_REFRESH_MS,includeFuel:true});
  const places=useMemo(()=>{
    const loaded=mergePinnedPlaces(nearbyPlaces,pinnedPlaces);
    const base=showFuelStations&&!hidePolicePlaces?loaded:loaded.filter(place=>
      (showFuelStations||place.kind!=='fuel')&&!(hidePolicePlaces&&isPolicePlace(place)));
    if(!highlightPlaces.length)return base;
    // Highlighted places skip the filters above (e.g. "Pelo caminho" fuel stations).
    const ids=new Set(highlightPlaces.map(place=>place.id));
    return [...base.filter(place=>!ids.has(place.id)),...highlightPlaces];
  },[nearbyPlaces,pinnedPlaces,showFuelStations,hidePolicePlaces,highlightPlaces]);
  const [selectedStation, setSelectedStation] = useState<string | null>(null);
  const [stationSection, setStationSection] = useState<'prices' | 'comments'>('prices');
  const [stationMode,setStationMode] = useState<'view'|'edit'>('view');
  const [tollSection, setTollSection] = useState<'prices' | 'comments'>('prices');
  const [catalogToll, setCatalogToll] = useState<Place | null>(null);
  const openStation = (id: string, section: 'prices' | 'comments' = 'prices', mode: 'view'|'edit' = 'view') => { setStationSection(section); setStationMode(mode); setSelectedStation(id); };
  const openToll = (id: string, section: 'prices' | 'comments' = 'prices', place: Place | null = null) => { setTollSection(section); setCatalogToll(place); setSelectedTollId(id); };
  const [selectedTollId,setSelectedTollId]=useState<string|null>(null);
  const selectedToll: RouteToll | undefined = tolls.find(t => t.id === selectedTollId) || (catalogToll && selectedTollId === catalogToll.id ? { id: catalogToll.id, name: catalogToll.name, coords: [catalogToll.lat, catalogToll.lng], sourceUrl: catalogToll.sourceUrl, passages: 1, price: null } : undefined);
  const [selectedPlace, setSelectedPlace] = useState<{ place: Place; editNightlyRate: boolean } | null>(null);
  const openPlace: RoleMarkerActions['onPlace'] = (id, mode) => {
    const place = places.find(item => item.id === id);
    if (place) setSelectedPlace({ place, editNightlyRate: mode === 'edit-nightly-rate' });
  };
  const [feedbackPlace,setFeedbackPlace]=useState<RoleVectorMarker|null>(null);
  // Keep the current data/actions available to async MapLibre initialization.
  // Changing one confirmed fuel price must not rebuild every other pin.
  const includeTouristCatalog=showPlaces&&touristHighlights&&!navigationMode;
  const placeInputs={stations:fuel.stations,places,tolls,navigationMode,tollVehicleType,
    viewportScopedPlaces:showPlaces,includeTouristCatalog};
  const vectorPlaceInputsRef=useRef(placeInputs);
  vectorPlaceInputsRef.current=placeInputs;
  const vectorPlaceActionsRef=useRef<RoleMarkerActions>({
    onStation:(id,section,mode)=>openStation(id,section,mode),
    onToll:(id,section,place)=>openToll(id,section,place),
    onPlace:openPlace,
    onGoToPlace: onGoToPlace ? entry=>onGoToPlace({id:entry.id,name:entry.name,coords:entry.coords}) : undefined,
    onReport:setFeedbackPlace
  });
  vectorPlaceActionsRef.current={
    onStation:(id,section,mode)=>openStation(id,section,mode),
    onToll:(id,section,place)=>openToll(id,section,place),
    onPlace:openPlace,
    onGoToPlace: onGoToPlace ? entry=>onGoToPlace({id:entry.id,name:entry.name,coords:entry.coords}) : undefined,
    onReport:setFeedbackPlace
  };


  const [currentStyle, setCurrentStyle] = useState<MapStyleType>(initialStyle);
  const [showStyleMenu, setShowStyleMenu] = useState(false);
  const [tileError, setTileError] = useState(false);
  const [tileRetryCount, setTileRetryCount] = useState(0);
  const [selectedRoadAlert, setSelectedRoadAlert] = useState<RoadAlert | null>(null);
  const [alertMarker, setAlertMarker] = useState<MarkerPopupAnchor | null>(null);
  const [alertCheckBusy, setAlertCheckBusy] = useState(false);
  const [alertCheckMessage, setAlertCheckMessage] = useState('');
  const [alertCheckError, setAlertCheckError] = useState('');
  const visibleRoadAlertInput=useMemo(()=>{
    const zoom=mapInstanceRef.current?.getZoom()??0;
    const highway=radarZoom && roadAlerts.some(alert=>alert.kind==='speed_camera') &&
      mapPositionIsOnHighway(vectorRoutesReady?vectorMapRef.current:null,userLiveCoords,userGpsAccuracyMeters);
    return radarAlertsInView(roadAlerts,userLiveCoords,zoom,highway);
  },[roadAlerts,userLiveCoords,userGpsAccuracyMeters,radarZoom,viewportRevision,vectorRoutesReady,hasMapReady]);
  // The hybrid fallback's camera is owned by Leaflet. Keep radar markers and
  // their popups in that same layer, including when the vector base recovers.
  const radarMarkers=useMemo(()=>visibleRoadAlertInput.filter(alert=>alert.kind==='speed_camera'),[visibleRoadAlertInput]);
  const vectorRoadAlerts=useMemo(()=>visibleRoadAlertInput.filter(alert=>alert.kind!=='speed_camera'),[visibleRoadAlertInput]);
  roadAlertInputRef.current=vectorRoadAlerts;
  useEffect(()=>{
    setSelectedRoadAlert(current=>current?.kind==='speed_camera' &&
      !visibleRoadAlertInput.some(alert=>alert.id===current.id)?null:current);
  },[visibleRoadAlertInput]);
  const checkRoadAlert = async (present: boolean) => {
    if (!selectedRoadAlert || alertCheckBusy) return;
    setAlertCheckBusy(true); setAlertCheckError('');
    try {
      const gps = await getCurrentDeviceLocation();
      const answer = await confirmRoadAlert(selectedRoadAlert.id, present, gps);
      setAlertCheckMessage(answer.removed
        ? 'Ocorrência retirada do mapa após confirmação da comunidade.'
        : 'Confirmação registrada. Obrigado por ajudar a manter o mapa atualizado.');
      onRoadAlertUpdated?.();
    } catch (error) {
      setAlertCheckError((error as Error).message);
    } finally { setAlertCheckBusy(false); }
  };

  // Initialize Map
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapInstanceRef.current) return;

    const initialCenter=navigationMode?(userLiveCoords??userLastKnownCoords??originCoords):originCoords;
    const map = L.map(mapContainerRef.current, {
      center: resumeViewport?.center || initialCenter || [-14.2, -51.9],
      zoom: resumeViewport?.zoom ?? (initialCenter ? (navigationMode?NAVIGATION_ENTRY_ZOOM:11) : 4),
      minZoom: 1,
      zoomControl: false,
      // The convoy/detail map must retain immediate Leaflet zoom so a delayed
      // animated layer transform cannot move other participants after GPS fixes.
      // Full-screen road navigation keeps softer pinch increments and animation.
      zoomAnimation: roadStyle || navigationMode,
      fadeAnimation: roadStyle || navigationMode,
      zoomSnap: resumeViewport ? 0 : roadStyle || navigationMode ? 0.5 : 1,
      zoomDelta: roadStyle || navigationMode ? 0.5 : 1,
      attributionControl: true
    });

    let activePopup:L.Popup|null=null;
    let releasePopup:(()=>void)|undefined;
    const popupOpened=(event:L.PopupEvent)=>{
      const popup=event.popup,element=popup.getElement();
      if(!element)return;
      releasePopup?.();
      activePopup=popup;
      let anchor:HTMLElement|null=null;
      map.eachLayer(layer=>{if(layer instanceof L.Marker&&layer.getPopup()===popup)anchor=layer.getElement()??null;});
      releasePopup=trackMapBalloon(element,anchor,()=>map.closePopup(popup));
    };
    const popupClosed=(event:L.PopupEvent)=>{
      if(activePopup!==event.popup)return;
      releasePopup?.();releasePopup=undefined;activePopup=null;
    };
    map.on('popupopen',popupOpened);map.on('popupclose',popupClosed);

    // Estilo Waze: zoom apenas por pinça ou gesto; sem controles + e −.

    const group = L.layerGroup().addTo(map);
    layersGroupRef.current = group;

    const rainGroup = L.layerGroup().addTo(map);
    rainLayerGroupRef.current = rainGroup;
    roadAlertGroupRef.current = L.layerGroup().addTo(map);
    navigationPinGroupRef.current = L.layerGroup().addTo(map);
    livePinGroupRef.current = L.layerGroup().addTo(map);
    progressGroupRef.current = L.layerGroup().addTo(map);
    milestoneGroupRef.current=L.layerGroup().addTo(map);
    stopPinGroupRef.current = L.layerGroup().addTo(map);
    meetingPinGroupRef.current = L.layerGroup().addTo(map);
    convoyPinGroupRef.current = L.layerGroup().addTo(map);
    const idleFollow=createNavigationIdleFollow({
      active:()=>navigationModeRef.current,
      resume:()=>{
        const point=latestLiveCoords.current;
        if(!navigationModeRef.current || !point || !validMarkerPosition(point))return false;
        followSuspendedRef.current=false;
        cameraModeChangeRef.current?.('following');
        const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches??false;
        // Leaflet owns the fallback camera, so never move MapLibre independently.
        if(!reducedMotion)fallbackCameraBusyUntilRef.current=performance.now()+550;
        createHybridCameraPort(map).recenter(point,true,reducedMotion,policeOverviewRef.current);
        policeOverviewRef.current=false;
        return true;
      }
    });
    idleFollowRef.current=idleFollow;
    // Only a user's drag suspends following; programmatic GPS panning does not.
    const pauseFollowing = () => {
      if(!navigationModeRef.current)return;
      policeOverviewRef.current=false;
      idleFollow.activity();
      if(followSuspendedRef.current)return;
      // Interrupt our animation once on first contact, before Leaflet's pan
      // threshold. Repeated pinch/drag events must not stop a gesture in flight.
      createHybridCameraPort(map).stop();
      followSuspendedRef.current=true;
      cameraModeChangeRef.current?.('exploring');
    };
    map.on('dragstart',pauseFollowing);
    map.on('boxzoomstart',pauseFollowing);
    const holdHidden=()=>{
      if(!document.hidden||!navigationModeRef.current||followSuspendedRef.current)return;
      createHybridCameraPort(map).stop();followRefreshRef.current=true;
    };
    document.addEventListener('visibilitychange',holdHidden);
    // Pinch, trackpad, double-tap and keyboard zoom count as user exploration,
    // just like dragging: GPS follow must not recenter while zooming.
    // They are detected on the map canvas, not on floating navigation controls.
    const unbindManualZoom=bindManualMapZoom(map.getContainer(),pauseFollowing);
    const activePointers=new Set<number>();
    const pointerDown=(event:PointerEvent)=>{
      if(!navigationModeRef.current)return;
      activePointers.add(event.pointerId);
      pauseFollowing();
      idleFollow.hold();
    };
    const pointerUp=(event:PointerEvent)=>{
      activePointers.delete(event.pointerId);
      if(activePointers.size===0)idleFollow.release();
    };
    const gestureEnd=()=>{if(activePointers.size===0)idleFollow.release();};
    map.getContainer().addEventListener('pointerdown',pointerDown,{passive:true});
    document.addEventListener('pointerup',pointerUp,{passive:true});
    document.addEventListener('pointercancel',pointerUp,{passive:true});
    map.on('dragend',gestureEnd);
    map.on('boxzoomend',gestureEnd);
    map.on('zoomend',gestureEnd);

    mapInstanceRef.current = map;
    setHasMapReady(true);

    // Returning from another app may not change container dimensions, so a
    // ResizeObserver alone cannot repair a stale vector canvas.
    const unbindResumeRefresh=bindMapResumeRefresh(document,window,()=>{
      if(mapInstanceRef.current!==map)return;
      map.invalidateSize({animate:false,debounceMoveend:true});
      const gl=vectorMapRef.current;
      if(gl){gl.resize();gl.triggerRepaint();}
    });

    // Handle container resize to ensure tiles NEVER remain blank white
    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize();
    });
    resizeObserver.observe(mapContainerRef.current);

    const resizeTimer = setTimeout(() => {
      map.invalidateSize();
    }, 200);

    return () => {
      clearTimeout(resizeTimer);
      resizeObserver.disconnect();
      unbindResumeRefresh();
      map.off('dragstart',pauseFollowing);
      map.off('boxzoomstart',pauseFollowing);
      document.removeEventListener('visibilitychange',holdHidden);
      map.off('dragend',gestureEnd);
      map.off('boxzoomend',gestureEnd);
      map.off('zoomend',gestureEnd);
      map.getContainer().removeEventListener('pointerdown',pointerDown);
      document.removeEventListener('pointerup',pointerUp);
      document.removeEventListener('pointercancel',pointerUp);
      idleFollow.dispose();idleFollowRef.current=null;
      unbindManualZoom();
      map.stop();
      releasePopup?.();map.off('popupopen',popupOpened);map.off('popupclose',popupClosed);
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  // Same draggable editing affordance on the raster/Leaflet fallback.
  useEffect(()=>{setSelectedEditPoint(null);},[routePath,Boolean(onDragWaypoint),navigationMode]);
  useEffect(()=>{
    const map=mapInstanceRef.current;
    if(!map || !selectedEditPoint || !onDragWaypoint || navigationMode){
      editorMarkerRef.current?.remove();editorMarkerRef.current=null;return;
    }
    const icon=L.divIcon({className:'role-route-edit-marker',
      html:'<span aria-label="Arraste a bolinha para alterar a rota" style="display:grid;place-items:center;width:44px;height:44px;cursor:grab"><span style="display:block;width:20px;height:20px;border-radius:50%;border:3px solid #2563eb;background:white;box-shadow:0 2px 9px #1e40af66"></span></span>',
      iconSize:[44,44],iconAnchor:[22,22]});
    const marker=L.marker(selectedEditPoint,{icon,draggable:true,zIndexOffset:2400,autoPan:true}).addTo(map);
    marker.on('dragend',()=>{const p=marker.getLatLng();setSelectedEditPoint([p.lat,p.lng]);onDragWaypointRef.current?.([p.lat,p.lng]);});
    editorMarkerRef.current=marker;
    return()=>{marker.remove();if(editorMarkerRef.current===marker)editorMarkerRef.current=null;};
  },[hasMapReady,selectedEditPoint?.[0],selectedEditPoint?.[1],Boolean(onDragWaypoint),navigationMode]);

  // O mapa pode ser explorado sem GPS: descobrir dados do local central após zoom.
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const handleMovement = () => {
      const root=mapContainerRef.current?.parentElement;
      if(root){
        const center=map.getCenter();
        root.dataset.mapCenter=JSON.stringify([center.lat,center.lng]);
        root.dataset.mapZoom=String(map.getZoom());
      }
      setViewportRevision(value => value + 1);
      const bounds=map.getBounds();
      onRoadAlertViewportChange?.({south:bounds.getSouth(),north:bounds.getNorth(),
        west:bounds.getWest(),east:bounds.getEast()});
      const query=mapPlaceViewport({south:bounds.getSouth(),north:bounds.getNorth(),
        west:bounds.getWest(),east:bounds.getEast()},map.getZoom());
      // Keep already queried markers anchored while zooming out of search range.
      if(query||map.getZoom()>=9)setPlaceViewport(current=>sameMapPlaceQuery(current,query)?current:query);
      if (routePath.length || originCoords) return;
      if (map.getZoom() < 10) { setViewportCenter(null); return; }
      const center = map.getCenter();
      setViewportCenter(current => {
        const next: [number, number] = [Math.round(center.lat * 100)/100, Math.round(center.lng * 100)/100];
        return current && current[0]===next[0] && current[1]===next[1] ? current : next;
      });
    };
    const updateRadarZoom=()=>setRadarZoom(map.getZoom()>=RADAR_MIN_ZOOM);
    map.on('zoom', updateRadarZoom);
    updateRadarZoom();
    map.on('moveend', handleMovement);
    map.on('zoomend', handleMovement);
    handleMovement();
    return () => { map.off('zoom', updateRadarZoom); map.off('moveend', handleMovement); map.off('zoomend', handleMovement); };
  }, [hasMapReady, routePath.length, originCoords?.[0], originCoords?.[1]]);

  useEffect(() => {
    // O GPS atualiza várias vezes por minuto; centralizar apenas sob comando evita
    // a animação de descida do mapa a cada atualização ou troca de alternativa.
    if (centerOnUserRequest <= lastCenterRequestRef.current) return;
    if (!userLiveCoords || !validMarkerPosition(userLiveCoords) || !mapInstanceRef.current) return;
    // Consume only after a valid fix and map exist; a permission request can
    // resolve before the first location arrives. Later fixes must not replay it.
    lastCenterRequestRef.current=centerOnUserRequest;
    policeOverviewRef.current=false;
    idleFollowRef.current?.reset();
    if(followSuspendedRef.current){
      followSuspendedRef.current=false;
      if(navigationModeRef.current)cameraModeChangeRef.current?.('following');
    }
    const map = mapInstanceRef.current;
    const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    // Hybrid map: Leaflet is the only camera owner. MapLibre follows its viewport.
    if(!reducedMotion)fallbackCameraBusyUntilRef.current=performance.now()+550;
    createHybridCameraPort(map).recenter(userLiveCoords,navigationModeRef.current,reducedMotion,true);
    // GPS/readiness changes retry a pending command, never a consumed one.
  }, [centerOnUserRequest,userLiveCoords?.[0],userLiveCoords?.[1],hasMapReady]);



  useEffect(() => {
    const map=mapInstanceRef.current;
    if(!map)return;
    const handleClick=(event:L.LeafletMouseEvent)=>{
      // The MapLibre layer is non-interactive while Leaflet owns gestures, but
      // rendered vector alternatives are still selectable by hit-testing them.
      // Selecting a route must not also trigger "choose map coordinates".
      const gl=vectorMapRef.current;
      if(vectorRoutesReady && gl && selectRouteRef.current && alternativeRouteIdsRef.current.size){
        try{
          const id=queryRoleVectorAlternative(gl,
            [event.latlng.lat,event.latlng.lng],alternativeRouteIdsRef.current);
          if(id){selectRouteRef.current(id);return;}
        }catch{ /* A style reload must not prevent an ordinary map click. */ }
      }
      if(!navigationMode && onDragWaypointRef.current){
        const tap=map.latLngToContainerPoint(event.latlng);
        const point=routeEditPoint(tap,[routePath],coords=>map.latLngToContainerPoint(coords));
        setSelectedEditPoint(point);
        if(point)return;
      }
      onSelectCoordinates?.([event.latlng.lat,event.latlng.lng]);
    };
    map.on('click',handleClick);
    return ()=>{map.off('click',handleClick);};
  },[onSelectCoordinates,vectorRoutesReady,routePath,navigationMode]);

  const rasterPlaceControllerRef=useRef<ReturnType<typeof createLeafletPlaceMarkerController>|null>(null);
  useEffect(()=>{
    const map=mapInstanceRef.current;
    if(!hasMapReady||!map||vectorMarkersReady)return;
    const controller=createLeafletPlaceMarkerController(map,{
      onStation:(id,section,mode)=>vectorPlaceActionsRef.current.onStation(id,section,mode),
      onToll:(id,section,place)=>vectorPlaceActionsRef.current.onToll(id,section,place),
      onPlace:(id,mode)=>vectorPlaceActionsRef.current.onPlace(id,mode),
      ...(onGoToPlace?{onGoToPlace:(entry:RoleVectorMarker)=>vectorPlaceActionsRef.current.onGoToPlace?.(entry)}:{}),
      onReport:entry=>vectorPlaceActionsRef.current.onReport(entry)
    });
    rasterPlaceControllerRef.current=controller;
    controller.update(selectRoleVectorMarkers(vectorPlaceInputsRef.current));
    return()=>{controller.destroy();if(rasterPlaceControllerRef.current===controller)rasterPlaceControllerRef.current=null;};
  },[hasMapReady,vectorMarkersReady]);
  useEffect(()=>{
    rasterPlaceControllerRef.current?.update(selectRoleVectorMarkers(vectorPlaceInputsRef.current));
  },[fuel.stations,places,tolls,tollVehicleType,showPlaces,vectorMarkersReady,includeTouristCatalog]);

  // Install MapLibre pins once per vector map lifecycle, not after every
  // station price refresh. The Leaflet fallback remains available until ready.
  useEffect(()=>{
    const gl=vectorMapRef.current;
    if(!vectorRoutesReady || !gl){
      setVectorMarkersReady(false);
      return;
    }
    let disposed=false;
    void import('../services/mapLibrePlaceMarkers').then(({createRoleMaplibreMarkerController})=>{
      if(disposed || vectorMapRef.current!==gl)return;
      let controller:RoleMarkerController|null=null;
      try{
        controller=createRoleMaplibreMarkerController(gl,{
          onStation:(id,section,mode)=>vectorPlaceActionsRef.current.onStation(id,section,mode),
          onToll:(id,section,place)=>vectorPlaceActionsRef.current.onToll(id,section,place),
          onPlace:(id,mode)=>vectorPlaceActionsRef.current.onPlace(id,mode),
      ...(onGoToPlace?{onGoToPlace:(entry:RoleVectorMarker)=>vectorPlaceActionsRef.current.onGoToPlace?.(entry)}:{}),
          onReport:entry=>vectorPlaceActionsRef.current.onReport(entry)
        },()=>mapInstanceRef.current?.getZoom()??gl.getZoom(),
          dy=>mapInstanceRef.current?.panBy([0,dy],{animate:false}));
        controller.update(selectRoleVectorMarkers(vectorPlaceInputsRef.current));
        vectorPlaceControllerRef.current=controller;
        setVectorMarkersReady(true);
      }catch{
        controller?.destroy();
        vectorPlaceControllerRef.current=null;
        setVectorMarkersReady(false);
      }
    }).catch(()=>{if(!disposed)setVectorMarkersReady(false);});
    return ()=>{
      disposed=true;
      vectorPlaceControllerRef.current?.destroy();
      vectorPlaceControllerRef.current=null;
    };
  },[vectorRoutesReady]);

  // Incremental updates: other markers, their click handlers and camera persist.
  useEffect(()=>{
    const controller=vectorPlaceControllerRef.current;
    if(!controller)return;
    try{controller.update(selectRoleVectorMarkers(vectorPlaceInputsRef.current));}
    catch{
      controller.destroy();
      vectorPlaceControllerRef.current=null;
      setVectorMarkersReady(false);
    }
  },[fuel.stations,places,tolls,navigationMode,tollVehicleType,includeTouristCatalog]);

  // Update presentation context without rebuilding pins or reloading tiles.
  useEffect(()=>{
    const gl=vectorMapRef.current;
    const inputs={zoom:gl?.getZoom()??mapInstanceRef.current?.getZoom()??0,navigationMode,
      location:userLiveCoords,accuracyMeters:userGpsAccuracyMeters,
      showRouteServices:!navigationMode&&routePath.length>1,densityMode:placeDensityMode,touristHighlights:includeTouristCatalog};
    vectorPlaceControllerRef.current?.setContext(inputs);
    rasterPlaceControllerRef.current?.setContext(inputs);
  },[userLiveCoords,userGpsAccuracyMeters,navigationMode,vectorMarkersReady,hasMapReady,routePath.length,placeDensityMode,includeTouristCatalog]);

  // Usa exatamente as coleções cujos marcadores são desenhados pelas camadas acima.
  // Ao arrastar ou ampliar o mapa a lista muda, mas nenhum local fictício é criado.
  useEffect(() => {
    const map = mapInstanceRef.current;
    const publish = visibleCallbackRef.current;
    if (!map || !publish) return;
    const bounds = map.getBounds();
    const center=map.getCenter();
    const ordered=standaloneVisiblePlaces({
      markers:selectRoleVectorMarkers(vectorPlaceInputsRef.current),stations:fuel.stations,places,stops,
      center:[center.lat,center.lng],contains:coords=>bounds.contains(coords),zoom:map.getZoom(),
      showRouteServices:!navigationMode&&routePath.length>1
    });
    const signature = visiblePlacesSignature(ordered);
    if (signature !== visibleKeyRef.current) {
      visibleKeyRef.current = signature;
      publish(ordered);
    }
  }, [fuel.stations, places, tolls, stops, navigationMode, showFuelStations,showPlaces, tollVehicleType, viewportRevision, hasMapReady]);

  const openRoadAlert = (alert: RoadAlert, marker: MarkerPopupAnchor | null) => {
    setSelectedRoadAlert(alert);
    setAlertMarker(marker);
    setAlertCheckMessage('');
    setAlertCheckError('');
  };
  const openRoadAlertRef=useRef(openRoadAlert);
  openRoadAlertRef.current=openRoadAlert;

  // Raster fallback: report expiry/removal or a newly approved report must
  // not remove unrelated alert buttons and their open confirmation dialogs.
  useEffect(()=>{
    const group=roadAlertGroupRef.current;
    if(!group)return;
    const existing=roadAlertFallbackMarkersRef.current;
    const visible=selectVisibleRoadAlerts(vectorAlertsReady?radarMarkers:visibleRoadAlertInput);
    const wanted=new Set(visible.map(alert=>alert.id));
    for(const [id,record] of existing){
      if(!wanted.has(id)){group.removeLayer(record.marker);existing.delete(id);}
    }
    for(const alert of visible){
      const record=existing.get(alert.id);
      const change=roadAlertMarkerChange(record?.alert||null,alert);
      if(change==='keep'){
        record!.alert=alert;
        continue;
      }
      if(change==='move'){
        record!.marker.setLatLng([alert.lat,alert.lng]);
        record!.alert=alert;
        continue;
      }
      const icon=L.divIcon({
        className:'road-alert-marker',
        html:createRoadAlertIconElement(alert.kind),
        iconSize:[38,38],iconAnchor:[19,19]
      });
      const marker=L.marker([alert.lat,alert.lng],{icon,keyboard:true,title:roadAlertTitle(alert),zIndexOffset:2100+roadAlertLayerPriority(alert.kind)}).addTo(group);
      const open=()=>{
        const current=existing.get(alert.id)?.alert??alert;
        const map=mapInstanceRef.current,element=marker.getElement();
        openRoadAlertRef.current(current,current.kind==='speed_camera'&&map&&element?{
          element,
          mount(content,close){
            const popup=L.popup({className:'role-place-balloon-popup role-radar-popup',offset:[0,-8],
              minWidth:0,maxWidth:285,autoPanPadding:[12,12],closeButton:false,closeOnClick:false})
              .setLatLng(marker.getLatLng()).setContent(content).openOn(map);
            popup.on('remove',close);
            return ()=>{popup.off('remove',close);popup.remove();};
          }
        }:null);
      };
      const element=marker.getElement();
      if(element){
        element.setAttribute('aria-label',`${roadAlertTitle(alert)}. ${alert.source?'Ver detalhes do radar':'Confirmar se ainda está no local'}`);
        const unbind=bindMapMarkerActivation(element,open);
        marker.once('remove',unbind);
      }else marker.on('click',open);
      if(record)group.removeLayer(record.marker);
      existing.set(alert.id,{alert,marker});
    }
  },[visibleRoadAlertInput,radarMarkers,vectorAlertsReady]);

  // Install the vector controller once per MapLibre lifecycle. Reloading
  // reports uses its incremental update; the other icons stay mounted.
  useEffect(()=>{
    const gl=vectorMapRef.current;
    if(!vectorRoutesReady || !gl){
      setVectorAlertsReady(false);
      return;
    }
    let disposed=false;
    void import('../services/mapLibreRoadAlertMarkers').then(({createRoleMaplibreRoadAlertController})=>{
      if(disposed || vectorMapRef.current!==gl)return;
      let controller:RoadAlertPinController|null=null;
      try{
        controller=createRoleMaplibreRoadAlertController(gl,
          (alert,marker)=>openRoadAlertRef.current(alert,marker));
        controller.update(roadAlertInputRef.current);
        vectorRoadAlertControllerRef.current=controller;
        setVectorAlertsReady(true);
      }catch{
        controller?.destroy();
        vectorRoadAlertControllerRef.current=null;
        setVectorAlertsReady(false);
      }
    }).catch(()=>{if(!disposed)setVectorAlertsReady(false);});
    return ()=>{
      disposed=true;
      vectorRoadAlertControllerRef.current?.destroy();
      vectorRoadAlertControllerRef.current=null;
    };
  },[vectorRoutesReady]);

  useEffect(()=>{
    const controller=vectorRoadAlertControllerRef.current;
    if(!controller)return;
    try{controller.update(vectorRoadAlerts);}
    catch{
      controller.destroy();
      vectorRoadAlertControllerRef.current=null;
      setVectorAlertsReady(false);
    }
  },[vectorRoadAlerts]);

  // Mapa vetorial MapLibre (base) mantendo temporariamente marcadores e gestos Leaflet.
  // Caso WebGL ou OpenFreeMap não carregue, cai para os tiles OSM sem deixar o mapa vazio.
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    vectorMapRef.current = null;
    setVectorRoutesReady(false);
    if (currentTileLayerRef.current) {
      map.removeLayer(currentTileLayerRef.current);
      currentTileLayerRef.current = null;
    }

    const tileConfig = TILE_PROVIDERS[roadStyle || navigationMode ? 'light' : currentStyle];
    const showVector = (roadStyle || navigationMode ? 'light' : currentStyle) === 'light';
    setTileError(false);
    let disposed = false;
    let vectorLoaded = false;
    let rasterShown = false;
    let vectorTimer: ReturnType<typeof setTimeout> | null = null;
    let attributionAdded = false;
    const vectorAttribution = '&copy; <a href="https://openfreemap.org/">OpenFreeMap</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

    const showRaster = () => {
      if (disposed || rasterShown) return;
      rasterShown = true;
      let consecutiveErrors = 0;
      const raster = L.tileLayer(tileConfig.url, {
        maxZoom: tileConfig.maxZoom,
        attribution: tileConfig.attribution,
        subdomains: tileConfig.url.includes('{s}') ? 'abc' : ''
      });
      raster.on('tileerror', () => {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 3) setTileError(true);
      });
      raster.on('tileload', () => {
        consecutiveErrors = 0;
        setTileError(false);
      });
      raster.addTo(map);
      raster.bringToBack();
      currentTileLayerRef.current = raster;
    };

    if (showVector) {
      void import('../services/mapLibreBridge').then(({ canRenderVectorMap, createRoleVectorLayer, applyRoleVectorPalette }) => {
        if (disposed) return;
        if (!canRenderVectorMap()) { showRaster(); return; }
        try {
          const vector = createRoleVectorLayer(appearanceTheme);
          vector.addTo(map);
          currentTileLayerRef.current = vector;
          const gl = vector.getMaplibreMap();
          map.attributionControl?.addAttribution(vectorAttribution);
          attributionAdded = true;
          const fallback = () => {
            if (disposed || vectorLoaded) return;
            if (vectorTimer) clearTimeout(vectorTimer);
            map.removeLayer(vector);
            if (currentTileLayerRef.current === vector) currentTileLayerRef.current = null;
            if (attributionAdded) { map.attributionControl?.removeAttribution(vectorAttribution); attributionAdded = false; }
            vectorMapRef.current = null;
            setVectorRoutesReady(false);
            showRaster();
          };
          gl.once('load', () => {
            if (disposed) return;
            vectorLoaded = true;
            if (vectorTimer) clearTimeout(vectorTimer);
            applyRoleVectorPalette(gl,appearanceTheme,navigationMode,roadStyle);
            vectorMapRef.current = gl;
            setVectorRoutesReady(true);
            setTileError(false);
          });
          // Falha inicial de estilo/WebGL ou de rede: o mapa raster continua funcional.
          gl.on('error', () => { if (!vectorLoaded) fallback(); });
          vectorTimer = setTimeout(fallback, 12000);
        } catch {
          if (currentTileLayerRef.current) {
            try { map.removeLayer(currentTileLayerRef.current); } catch { /* camada incompleta */ }
            currentTileLayerRef.current = null;
          }
          if (attributionAdded) { map.attributionControl?.removeAttribution(vectorAttribution); attributionAdded = false; }
          showRaster();
        }
      }).catch(() => { if (!disposed) showRaster(); });
    } else {
      showRaster();
    }

    const resizeTimer = setTimeout(() => {
      if (!disposed && mapInstanceRef.current === map) map.invalidateSize();
    }, 120);
    return () => {
      disposed = true;
      const activeVector = vectorMapRef.current;
      if (activeVector) {
        try{clearRoleVectorMilestones(activeVector);}catch{/* style já removido */}
        try{clearRoleVectorRoutes(activeVector);}catch{/* style já removido */}
      }
      vectorMapRef.current = null;
      if (vectorTimer) clearTimeout(vectorTimer);
      clearTimeout(resizeTimer);
      if (attributionAdded) map.attributionControl?.removeAttribution(vectorAttribution);
    };
  }, [currentStyle, roadStyle, navigationMode, tileRetryCount, appearanceTheme]);


  // Trajetos do OSRM são desenhados diretamente no MapLibre após carregar o
  // estilo vetorial. Atualizamos dados do GPS sem recriar a base nem mudar zoom.
  useEffect(() => {
    const gl=vectorMapRef.current;
    if(!vectorRoutesReady || !gl){
      setVectorRoutePaintReady(false);
      mapContainerRef.current?.removeAttribute('data-role-vector-routes');
      return;
    }
    let disposed=false;
    const updateWhenStyleReady=()=>{
      if(disposed || !gl.isStyleLoaded())return;
      // The map's initial "load" event can precede a fully initialized style.
      // Until this succeeds, the raster Leaflet lines remain as an overlay.
      try{
        const featureCount=updateRoleVectorRoutes(gl,{
          routePath,alternatives:routeAlternatives,selectedRouteId,
          modalityColor:(MODALITY_COLORS[routeModality] || MODALITY_COLORS.panoramica).primary,
          userLocation:userLiveCoords,
          travelledDistanceKm,totalRouteKm,navigationMode,blueRoute,theme:appearanceTheme,policeActive:Boolean(policeRoute)
        });
        if(featureCount>0){
          mapContainerRef.current?.setAttribute('data-role-vector-routes',String(featureCount));
          setVectorRoutePaintReady(true);
        }else{
          mapContainerRef.current?.removeAttribute('data-role-vector-routes');
          setVectorRoutePaintReady(false);
        }
        gl.off('styledata',updateWhenStyleReady);
        gl.off('idle',updateWhenStyleReady);
      }catch{
        mapContainerRef.current?.removeAttribute('data-role-vector-routes');
        setVectorRoutePaintReady(false);
        // A style update must never leave the route invisible or break the GPS.
        gl.off('styledata',updateWhenStyleReady);
        gl.off('idle',updateWhenStyleReady);
        setVectorRoutesReady(false);
      }
    };
    if(gl.isStyleLoaded())updateWhenStyleReady();
    else{
      setVectorRoutePaintReady(false);
      gl.on('styledata',updateWhenStyleReady);
      gl.on('idle',updateWhenStyleReady);
    }
    return ()=>{
      disposed=true;
      gl.off('styledata',updateWhenStyleReady);
      gl.off('idle',updateWhenStyleReady);
    };
  },[vectorRoutesReady,routePath,routeAlternatives,selectedRouteId,
    routeModality,userLiveCoords,travelledDistanceKm,totalRouteKm,navigationMode,blueRoute,appearanceTheme,policeRoute]);

  // Milestone dots are decoration only. Keep them in one native circle layer,
  // separate from GPS progress updates (which can arrive every second).
  useEffect(()=>{
    const gl=vectorMapRef.current;
    if(!vectorRoutesReady || !gl){
      setVectorMilestonesReady(false);
      return;
    }
    try{
      updateRoleVectorMilestones(gl,routePath,
        (MODALITY_COLORS[routeModality] || MODALITY_COLORS.panoramica).primary,
        !navigationMode && !roadStyle && !blueRoute);
      milestoneGroupRef.current?.clearLayers();
      setVectorMilestonesReady(true);
    }catch{
      setVectorMilestonesReady(false);
    }
  },[vectorRoutesReady,routePath,routeModality,navigationMode,roadStyle,blueRoute]);

  // Raster/older devices still see the same sampled OSRM route dots.
  // Never generate thousands of Leaflet DOM markers on a long journey.
  useEffect(()=>{
    const group=milestoneGroupRef.current;
    if(!group)return;
    group.clearLayers();
    if(vectorMilestonesReady || navigationMode || roadStyle || blueRoute)return;
    const color=(MODALITY_COLORS[routeModality] || MODALITY_COLORS.panoramica).primary;
    for(const point of selectRouteMilestones(routePath)){
      const icon=L.divIcon({
        className:'route-milestone-marker',
        html:`<div style="width:10px;height:10px;background:#fff;border:2.5px solid ${color};border-radius:50%"></div>`,
        iconSize:[10,10],iconAnchor:[5,5]
      });
      L.marker(point,{icon,interactive:false,keyboard:false}).addTo(group);
    }
  },[routePath,routeModality,navigationMode,roadStyle,blueRoute,vectorMilestonesReady]);

  // Base vetorial pronta: pins de GPS, origem e destino saem da camada Leaflet.
  // O controlador MapLibre mantém os elementos vivos entre atualizações do GPS.
  useEffect(() => {
    if (!vectorRoutesReady || !vectorMapRef.current) {
      setVectorNavigationReady(false);
      return;
    }
    const gl=vectorMapRef.current;
    let disposed=false;
    void import('../services/mapLibreNavigationPins').then(({createRoleNavigationPins})=>{
      if (disposed || vectorMapRef.current!==gl) return;
      try {
        const controller=createRoleNavigationPins(gl,point=>followArrowFrameRef.current(point));
        controller.update(navigationPinInputs.current);
        vectorNavigationController.current=controller;
        navigationPinGroupRef.current?.clearLayers();
        setVectorNavigationReady(true);
      } catch {
        vectorNavigationController.current?.destroy();
        vectorNavigationController.current=null;
        setVectorNavigationReady(false);
      }
    }).catch(()=>{if (!disposed) setVectorNavigationReady(false);});
    return ()=>{
      disposed=true;
      vectorNavigationController.current?.destroy();
      vectorNavigationController.current=null;
    };
  },[vectorRoutesReady]);

  useEffect(() => {
    vectorNavigationController.current?.update(navigationPinInputs.current);
  },[originCoords,destinationCoords,markerCoords,markerStale,userGpsTimestamp,userGpsAccuracyMeters,userSpeedMetersPerSecond,
    userHeadingDegrees,markerHeading,markerHeadingSpeed,originLabel,destinationLabel,navigationMode,roadStyle,routePath,travelledDistanceKm,totalRouteKm]);

  // Smoothly center and fly to focused coordinates (e.g. when user clicks "Ver no Mapa" on meeting point)
  useEffect(() => {
    const initial=initialFocusRef.current;initialFocusRef.current=false;
    if(initial && resumeViewport && sameMapFocus(focusedCoords,resumeViewport.focusedCoords))return;
    if (focusedCoords && mapInstanceRef.current) {
      const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
      createHybridCameraPort(mapInstanceRef.current).focus(focusedCoords,focusedZoom,reducedMotion);
    }
  }, [focusedCoords,focusedZoom]);

  // Region picker: frame every listed point once per request key.
  const lastAreaFitKeyRef=useRef<MapAreaFit['key']|undefined>(undefined);
  useEffect(()=>{
    const map=mapInstanceRef.current;
    if(!fitArea||!map||!hasMapReady||fitArea.key===lastAreaFitKeyRef.current)return;
    const bounds=mapAreaBounds(fitArea.points);
    if(!bounds)return;
    lastAreaFitKeyRef.current=fitArea.key;
    const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    if(!reducedMotion)fallbackCameraBusyUntilRef.current=performance.now()+900;
    createHybridCameraPort(map).fitArea?.(bounds,mapAreaFitPadding(fitArea.maxZoom),reducedMotion);
  },[fitArea,hasMapReady]);

  // Weather observations use MapLibre-native pins when the vector base exists.
  // The raster fallback stays available and keeps identical provider attribution.
  useEffect(()=>{
    const gl=vectorMapRef.current;
    if(!vectorRoutesReady || !gl){
      setVectorWeatherReady(false);
      return;
    }
    let disposed=false;
    void import('../services/mapLibreWeatherPins').then(({createRoleWeatherPins})=>{
      if(disposed || vectorMapRef.current!==gl)return;
      let controller:WeatherPinController|null=null;
      try{
        controller=createRoleWeatherPins(gl);
        const initial=weatherInputsRef.current;
        controller.avoidPosition(initial.position);
        controller.update(initial.weatherPoints,initial.showRainLayer);
        vectorWeatherControllerRef.current=controller;
        rainLayerGroupRef.current?.clearLayers();
        setVectorWeatherReady(true);
      }catch{
        controller?.destroy();
        vectorWeatherControllerRef.current=null;
        setVectorWeatherReady(false);
      }
    }).catch(()=>{if(!disposed)setVectorWeatherReady(false);});
    return ()=>{
      disposed=true;
      vectorWeatherControllerRef.current?.destroy();
      vectorWeatherControllerRef.current=null;
    };
  },[vectorRoutesReady]);

  useEffect(()=>{
    const controller=vectorWeatherControllerRef.current;
    if(!controller)return;
    try{controller.update(weatherPoints,showRainLayer);}
    catch{
      controller.destroy();
      vectorWeatherControllerRef.current=null;
      setVectorWeatherReady(false);
    }
  },[weatherPoints,showRainLayer]);

  useEffect(()=>{
    vectorWeatherControllerRef.current?.avoidPosition(markerCoords);
  },[markerCoords,vectorWeatherReady]);

  // Hide only rain symbols covering the live arrow; retain all other forecasts.
  // GPS/camera changes toggle visibility without recreating markers or routes.
  useEffect(()=>{
    const map=mapInstanceRef.current,group=rainLayerGroupRef.current;
    if(!map||!group||vectorWeatherReady)return;
    const refresh=()=>{
      const arrow=markerCoords?map.latLngToContainerPoint(markerCoords):undefined;
      group.eachLayer(layer=>{
        if(!(layer instanceof L.Marker))return;
        const element=layer.getElement();
        if(!element)return;
        const hidden=rainDropCoversArrow(map.latLngToContainerPoint(layer.getLatLng()),arrow);
        const visibility=hidden?'hidden':'';
        if(element.style.visibility!==visibility)element.style.visibility=visibility;
        if(hidden)layer.closePopup();
      });
    };
    refreshRainAvoidanceRef.current=refresh;refresh();
    map.on('move zoom',refresh);
    return()=>{
      map.off('move zoom',refresh);
      if(refreshRainAvoidanceRef.current===refresh)refreshRainAvoidanceRef.current=null;
    };
  },[markerCoords,vectorWeatherReady,weatherPoints,showRainLayer]);

  // GPS position is independent of static trip markers. Only the dynamic marker
  // moves; route stops and convoy meeting pins are NOT recreated per fix.
  useEffect(()=>{
    const motion=createGpsDisplayMotion((point,heading)=>{
      liveFallbackRef.current?.setLatLng(point);
      followArrowFrameRef.current(point);
      if(heading!==undefined)liveFallbackHeadingRef.current=arrowHeadingStyle(
        liveFallbackRef.current?.getElement()?.querySelector('svg')??null,liveFallbackHeadingRef.current,heading,null,true);
    });
    liveMotionRef.current=motion;
    return()=>{motion.destroy();liveMotionRef.current=null;};
  },[]);

  useEffect(() => {
    const map=mapInstanceRef.current;
    const group=livePinGroupRef.current;
    if (!map || !group) return;
    if (!markerCoords || vectorNavigationReady ||
        !Number.isFinite(markerCoords[0]) || !Number.isFinite(markerCoords[1]) ||
        Math.abs(markerCoords[0])>90 || Math.abs(markerCoords[1])>180) {
      group.clearLayers();
      liveFallbackRef.current=null;
      liveMotionRef.current?.update({enabled:false,reducedMotion:true});
      return;
    }
    const motion=liveMotionRef.current?.update({position:markerStale?undefined:markerCoords,
      timestamp:userGpsTimestamp,accuracyMeters:userGpsAccuracyMeters,speedMetersPerSecond:userSpeedMetersPerSecond,
      headingDegrees:userHeadingDegrees,routePath,travelledKm:travelledDistanceKm,totalKm:totalRouteKm,
      enabled:navigationMode,reducedMotion:window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches??false});
    const displayCoords=motion?.position??markerCoords;
    const existing=liveFallbackRef.current;
    if (existing && group.hasLayer(existing)) {
      existing.setLatLng(displayCoords);
      const element=existing.getElement();
      if(element){element.style.pointerEvents=navigationMode?'none':'auto';element.tabIndex=navigationMode?-1:0;setGpsMarkerState(element,markerStale);}
      return;
    }
    group.clearLayers();
    const icon=L.divIcon({
      className:'user-live-marker',
      html:`<div style="width:36px;height:36px;display:grid;place-items:center;">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="#2563eb" stroke="white" stroke-width="1.5" stroke-linejoin="round" style="filter:drop-shadow(0 2px 2px #0f172a66)" aria-hidden="true"><path d="M12 2 20 21 12 17 4 21 12 2Z"/></svg></div>`,
      iconSize:[36,36],iconAnchor:[18,18]
    });
    liveFallbackRef.current=L.marker(displayCoords,{icon,zIndexOffset:1000,
      interactive:!navigationMode,keyboard:!navigationMode})
      .addTo(group).bindPopup('<b>Sua Posição Atual (GPS)</b>');
    const element=liveFallbackRef.current.getElement();
    if(element)setGpsMarkerState(element,markerStale);
  },[markerCoords,markerStale,userGpsTimestamp,userGpsAccuracyMeters,userSpeedMetersPerSecond,userHeadingDegrees,
    vectorNavigationReady,navigationMode,routePath,travelledDistanceKm,totalRouteKm]);

  // Rotate the GPS arrow itself, never the Leaflet/MapLibre cameras separately.
  // Those cameras are still coupled through the hybrid adapter.
  useEffect(()=>{
    if(vectorNavigationReady)return;
    const svg=liveFallbackRef.current?.getElement()?.querySelector('svg') || null;
    const heading=navigationMode?liveMotionRef.current?.snapshot().headingDegrees:markerHeading;
    liveFallbackHeadingRef.current=arrowHeadingStyle(
      svg,liveFallbackHeadingRef.current,heading,navigationMode?null:markerHeadingSpeed,
      navigationMode||(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches??false)
    );
  },[userLiveCoords,userHeadingDegrees,markerHeading,markerHeadingSpeed,vectorNavigationReady,navigationMode]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!hasMapReady || !map || !policeRoute) return;
    const remove = addLeafletPoliceRoute(map, policeRoute);
    const camera = createHybridCameraPort(map);
    const height = map.getSize().y;
    camera.stop();
    followSuspendedRef.current = true;
    cameraModeChangeRef.current?.('exploring');
    camera.fitRoute([...policeRoute.routePath, policeRoute.station.coords],
      { topLeft: [30, Math.min(112, height * 0.22)], bottomRight: [30, Math.min(212, height * 0.42)], maxZoom: 16 });
    policeOverviewRef.current=true;
    idleFollowRef.current?.activity();
    return remove;
  }, [hasMapReady, policeRoute]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !hasMapReady || !roadClosures?.length) return;
    const paneName = 'ruavo-road-closures';
    const pane = map.getPane(paneName) || map.createPane(paneName);
    pane.style.zIndex = '420';
    const group = L.layerGroup().addTo(map);
    for (const closure of roadClosures) {
      const state = roadClosureState(closure);
      if (state === 'expired') continue;
      const style = { pane: paneName, weight: ROAD_CLOSURE_WIDTH, opacity: state === 'scheduled' ? 0.56 : 1,
        lineCap: 'butt' as const, bubblingMouseEvents: false };
      const line = L.polyline(closure.path, { ...style, color: ROAD_CLOSURE_ORANGE,
        className: 'ruavo-road-closure-orange' }).addTo(group);
      L.polyline(closure.path, { ...style, color: ROAD_CLOSURE_WHITE, dashArray: '10 10',
        interactive: false, className: 'ruavo-road-closure-white' }).addTo(group);
      line.bindPopup(() => roadClosurePopupContent(closure));
    }
    return () => { group.remove(); };
  }, [hasMapReady, roadClosures]);


  // Lightweight progress overlays for raster/legacy mode. Vector mode already
  // updates its GeoJSON source independently, with the exact same GPS split.
  useEffect(() => {
    const group=progressGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (vectorRoutesReady || !(navigationMode || blueRoute) || routePath.length<2) return;
    const progress=splitRouteAtPosition(routePath,userLiveCoords,travelledDistanceKm,totalRouteKm);
    const opacityScale=policeRoute?SOS_BACKGROUND_ROUTE_OPACITY:1;
    if (progress.remaining.length>1) {
      L.polyline(progress.remaining,{color:ROLE_ROUTE_DARK_OUTLINE,weight:19,opacity:0.96*opacityScale,lineCap:'round',lineJoin:'round'}).addTo(group);
      L.polyline(progress.remaining,{color:ROLE_VIBRANT_ROUTE_COLOR,weight:14,opacity:opacityScale,lineCap:'round',lineJoin:'round'}).addTo(group);
    }
    if (progress.travelled.length>1) {
      L.polyline(progress.travelled,{color:ROLE_TRAVELLED_ROUTE_COLOR,weight:13,opacity:opacityScale,lineCap:'round',lineJoin:'round'}).addTo(group);
    }
  },[vectorRoutesReady,routePath,userLiveCoords,travelledDistanceKm,totalRouteKm,navigationMode,blueRoute,appearanceTheme,policeRoute]);


  // Stable MapLibre marker collections: do not replace other drivers' DOM
  // when only a single participant's GPS changes.
  useEffect(() => {
    const gl=vectorMapRef.current;
    if(!vectorRoutesReady || !gl){
      setVectorTripPinsReady(false);
      return;
    }
    let disposed=false;
    void import('../services/mapLibreTripPins').then(({createRoleTripPins})=>{
      if(disposed || vectorMapRef.current!==gl)return;
      try{
        const controller=createRoleTripPins(gl,{openFuel:(id,section)=>openStation(id,section)});
        try {
          const data=tripPinsDataRef.current;
          controller.updateStops(data.stops);
          controller.updateMeetings(data.meetingPoints);
          controller.updateParticipants(data.convoyParticipants);
        } catch (error) {
          controller.destroy();
          throw error;
        }
        tripPinsControllerRef.current=controller;
        stopPinGroupRef.current?.clearLayers();
        meetingPinGroupRef.current?.clearLayers();
        convoyPinGroupRef.current?.clearLayers();
        convoyFallbackMarkersRef.current.clear();
        setVectorTripPinsReady(true);
      }catch{
        tripPinsControllerRef.current?.destroy();
        tripPinsControllerRef.current=null;
        setVectorTripPinsReady(false);
      }
    }).catch(()=>{if(!disposed)setVectorTripPinsReady(false);});
    return ()=>{
      disposed=true;
      tripPinsControllerRef.current?.destroy();
      tripPinsControllerRef.current=null;
    };
  },[vectorRoutesReady]);

  useEffect(()=>{
    const controller=tripPinsControllerRef.current;
    if(!controller)return;
    try{
      controller.updateStops(stops);
      controller.updateMeetings(meetingPoints);
      controller.updateParticipants(convoyParticipants);
    }catch{
      controller.destroy();
      tripPinsControllerRef.current=null;
      setVectorTripPinsReady(false);
    }
  },[stops,meetingPoints,convoyParticipants]);

  // Legacy/raster participants are also incremental. A single GPS fix must
  // not recreate another participant's icon or recompute the route bounds.
  useEffect(()=>{
    const group=convoyPinGroupRef.current;
    if(!group)return;
    const existing=convoyFallbackMarkersRef.current;
    if(vectorTripPinsReady){
      group.clearLayers();existing.clear();return;
    }
    const now=Date.now();
    const current=new Set<string>();
    for(const person of convoyParticipants){
      if(!person.isSharingLocation || !person.coords ||
        !Number.isFinite(person.coords[0]) || !Number.isFinite(person.coords[1]) ||
        Math.abs(person.coords[0])>90 || Math.abs(person.coords[1])>180 ||
        !person.lastLocationTimestamp)continue;
      const age=now-Date.parse(person.lastLocationTimestamp);
      if(!Number.isFinite(age) || age>180000 || age < -60000)continue;
      if(current.has(person.id))continue;
      current.add(person.id);
      const alert=activeConvoyAlert(person);
      const signature=JSON.stringify([person.name,person.vehicleType,person.isOrganizer,person.isStale,alert,person.alertAt]);
      const previous=existing.get(person.id);
      if(previous && previous.signature===signature){
        previous.marker.setLatLng(person.coords);
        continue;
      }
      if(previous){group.removeLayer(previous.marker);existing.delete(person.id);}
      const isMoto=person.vehicleType==='motorcycle';
      const shade=person.isStale?'#64748b':person.isOrganizer?'#dc2626':'#2563eb';
      const icon=L.divIcon({
        className:'convoy-participant-marker',
        html:`<div style="position:relative;background:${shade};color:white;padding:3px 8px;border-radius:9999px;font-size:10px;font-weight:700;display:inline-flex;align-items:center;gap:4px;box-shadow:0 4px 10px #0004;border:2px solid white;white-space:nowrap;"><span>${isMoto?'🏍️':'🚗'}</span><span>${escapeHtml(person.name.split(' ')[0])}</span>${person.isStale?'<span style="font-size:8px;opacity:.85">Sinal antigo</span>':''}${alert?convoyAlertBadge(alert).outerHTML:''}</div>`,
        iconSize:[90,26],iconAnchor:[45,13]
      });
      const marker=L.marker(person.coords,{icon,title:alert?`${person.name} · alerta no comboio`:person.name,zIndexOffset:950}).addTo(group);
      existing.set(person.id,{marker,signature});
    }
    for(const [id,record] of existing){
      if(!current.has(id)){group.removeLayer(record.marker);existing.delete(id);}
    }
  },[convoyParticipants,vectorTripPinsReady]);

  // Update static markers, alternatives and road shape only when those inputs change
  useEffect(() => {
    const map = mapInstanceRef.current;
    const group = layersGroupRef.current;
    const rainGroup = rainLayerGroupRef.current;
    const navigationGroup = navigationPinGroupRef.current;
    const stopGroup = stopPinGroupRef.current;
    const meetingGroup = meetingPinGroupRef.current;
    if (!map || !group || !rainGroup || !navigationGroup || !stopGroup || !meetingGroup) return;

    // Route switching only invalidates the route line group. Scenic stops,
    // meeting point popups, weather and navigation pins have independent inputs.
    const layerInputs:StaticLayerInputs={
      navigation:[originCoords,destinationCoords,originLabel,destinationLabel,
        navigationMode,roadStyle,vectorNavigationReady,destinationPinVisible],
      stops:[stops,vectorTripPinsReady],
      meetings:[meetingPoints,vectorTripPinsReady],
      weather:[weatherPoints,showRainLayer,vectorWeatherReady]
    };
    const layerChanges=changedStaticLayers(previousStaticLayerInputsRef.current,layerInputs);
    previousStaticLayerInputsRef.current=layerInputs;
    group.clearLayers();
    if(layerChanges.weather)rainGroup.clearLayers();
    if(layerChanges.navigation)navigationGroup.clearLayers();
    if(layerChanges.stops)stopGroup.clearLayers();
    if(layerChanges.meetings)meetingGroup.clearLayers();

    const bounds: L.LatLngExpression[] = [];

    // Helper for HTML markers
    const createHtmlIcon = (bgColor: string, text: string, iconHtml: string) => {
      return L.divIcon({
        className: 'custom-map-marker',
        html: `
          <div style="
            background-color: ${bgColor};
            color: white;
            padding: 5px 10px;
            border-radius: 9999px;
            font-size: 11px;
            font-weight: 700;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            box-shadow: 0 4px 14px rgba(0,0,0,0.3);
            border: 2px solid white;
            white-space: nowrap;
            max-width: 160px;
          ">
            <span>${iconHtml}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;max-width:115px">${escapeHtml(text)}</span>
          </div>
        `,
        iconSize: [110, 32],
        iconAnchor: [55, 16]
      });
    };

    // 1. Origin Marker
    if (originCoords && !navigationMode) {
      if (!vectorNavigationReady && layerChanges.navigation) {
      const originIcon = roadStyle ? L.divIcon({
        className:'map-origin-dot',
        html:'<span style="display:block;width:16px;height:16px;background:#16a34a;border:3px solid white;border-radius:50%;box-shadow:0 2px 7px #0003"></span>',
        iconSize:[16,16],iconAnchor:[8,8]
      }) : createHtmlIcon('#059669', originLabel, '🟢');
      const originMarker = L.marker(originCoords, { icon: originIcon }).addTo(navigationGroup);
      originMarker.bindPopup(`<b>Partida:</b> ${escapeHtml(originLabel)}`);
      }
      bounds.push(originCoords);
    }

    // 2. Destination Marker
    if (destinationCoords) {
      if (!vectorNavigationReady && layerChanges.navigation && destinationPinVisible) {
      const destIcon = roadStyle ? L.divIcon({
        className:'map-destination-dot',
        html:'<span style="display:block;width:17px;height:17px;background:#2563eb;border:3px solid white;border-radius:50%;box-shadow:0 2px 7px #0003"></span>',
        iconSize:[17,17],iconAnchor:[9,9]
      }) : createHtmlIcon('#2563eb', destinationLabel, '🏁');
      const destMarker = L.marker(destinationCoords, { icon: destIcon }).addTo(navigationGroup);
      destMarker.bindPopup(`<b>Chegada:</b> ${escapeHtml(destinationLabel)}`);
      }
      bounds.push(destinationCoords);
    }

    const opacityScale=policeRoute?SOS_BACKGROUND_ROUTE_OPACITY:1;
    // Desenha todas as alternativas abaixo do percurso ativo; toque numa linha para escolhê-la.
    // Usamos a geometria devolvida pelo OSRM, nunca uma linha reta estimada.
    if (!navigationMode && routeAlternatives.length > 1) {
      for (const option of routeAlternatives) {
        if (option.id === selectedRouteId || option.routePath.length < 2) continue;
        if (!vectorRoutesReady || !vectorRoutePaintReady) {
          // In raster fallback Leaflet draws and selects the same OSRM path.
          // When MapLibre is ready, the click handler above queries its own
          // rendered features; there are no overlapping invisible Leaflet lines.
          L.polyline(option.routePath, {color:'#ffffff',weight:9,opacity:.86*opacityScale,
            lineCap:'round',lineJoin:'round',interactive:false}).addTo(group);
          const alternative=L.polyline(option.routePath,{
            color:'#64748b',weight:5,opacity:.78*opacityScale,
            lineCap:'round',lineJoin:'round',interactive:true,bubblingMouseEvents:false
          }).addTo(group);
          alternative.on('click',()=>selectRouteRef.current?.(option.id));
          alternative.bindTooltip('Selecionar rota alternativa',{sticky:true,direction:'top'});
        }
        option.routePath.forEach(point=>bounds.push(point));
      }
    }

    // Navegação: azul claro à frente; azul escuro no trecho já percorrido.
    // A posição vem do GPS, sem colorir como concluído quando estiver fora da rota.
    const modalityStyle = MODALITY_COLORS[routeModality] || MODALITY_COLORS.panoramica;
    if (routePath && routePath.length > 1) {
      if (!vectorRoutesReady || !vectorRoutePaintReady) {
      L.polyline(routePath, { color: appearanceTheme==='dark'?'#2265ac':'#ffffff', weight: 10, opacity: 0.96*opacityScale,
        lineCap: 'round', lineJoin: 'round' }).addTo(group);
      if (!(navigationMode || blueRoute)) {
        L.polyline(routePath, { color: appearanceTheme==='dark'?'#2b91ff':modalityStyle.glow, weight: 7, opacity: 0.6*opacityScale,
          lineCap: 'round', lineJoin: 'round' }).addTo(group);
        L.polyline(routePath, { color: appearanceTheme==='dark'?'#4ab8ff':modalityStyle.primary, weight: 5, opacity: opacityScale,
          lineCap: 'round', lineJoin: 'round' }).addTo(group);
      }
      }
      routePath.forEach((point, index) => {
        bounds.push(point);
        // The milestone overlay is maintained independently above.
      });
    }

    // 4. Scenic Stops Markers
    if (stops && stops.length > 0) {
      stops.filter(stop => stop.category !== 'posto' || Boolean(stop.type)).forEach((stop, index) => {
        let emoji = '📍';
        let color = '#d97706';
        if (stop.category === 'mirante') { emoji = '🌄'; color = '#059669'; }
        if (stop.category === 'restaurante') { emoji = '🍽️'; color = '#ea580c'; }
        if (stop.category === 'posto') { emoji = '⛽'; color = '#0284c7'; }
        if (stop.category === 'cidade_historica') { emoji = '🏛️'; color = '#7c3aed'; }
        if (stop.category === 'parque') { emoji = '🌲'; color = '#15803d'; }
        if (stop.category === 'museu') { emoji = '🏛️'; color = '#4f46e5'; }
        if (stop.category === 'monumento') { emoji = '🗿'; color = '#0891b2'; }

        if (!vectorTripPinsReady && layerChanges.stops) {
        const fuelReference = stop.category === 'posto' ? stop.sourceUrl?.match(/openstreetmap\.org\/(node|way|relation)\/(\d+)/) : null;
        const stopIcon = fuelReference ? mapContributionIcon({ className: 'custom-stop-marker', name: stop.name, emoji: '⛽', color: '#047857', onPrices: () => openStation(`osm:${fuelReference[1]}:${fuelReference[2]}`), onComments: () => openStation(`osm:${fuelReference[1]}:${fuelReference[2]}`, 'comments') }) : L.divIcon({
          className: 'custom-stop-marker',
          html: `
            <div style="
              background-color: ${color};
              color: white;
              padding: 4px 8px;
              border-radius: 9999px;
              font-size: 10px;
              font-weight: 700;
              display: inline-flex;
              align-items: center;
              gap: 4px;
              box-shadow: 0 4px 10px rgba(0,0,0,0.25);
              border: 2px solid white;
              white-space: nowrap;
            ">
              <span>${emoji}</span>
              <span>${index + 1}. ${escapeHtml(stop.name.substring(0, 20))}</span>
            </div>
          `,
          iconSize: [95, 26],
          iconAnchor: [47, 13]
        });

        const m = L.marker([stop.lat, stop.lng], { icon: stopIcon, keyboard: !fuelReference }).addTo(stopGroup);
        if (fuelReference) {
          m.on('click', () => openStation(`osm:${fuelReference[1]}:${fuelReference[2]}`));
        }
        m.bindPopup(`
          <div style="font-family: system-ui; max-width: 220px;">
            <div style="font-weight: bold; font-size: 13px; margin-bottom: 4px;">${escapeHtml(stop.name)}</div>
            <div style="font-size: 11px; color: #475569; margin-bottom: 6px;">${escapeHtml(stop.description)}</div>
            <div style="font-size: 10px; color: #059669; font-weight: 700;">Parada recomendada: ${stop.recommendedMinutes} min</div>
          </div>
        `);
        }
        bounds.push([stop.lat, stop.lng]);
      });
    }

    // 5. Live GPS marker lives in a separate incremental layer above.

    // 6. Meeting Points (Pontos de Encontro do Comboio)
    if (meetingPoints && meetingPoints.length > 0) {
      meetingPoints.forEach((mp) => {
        let catIcon = '🚩';
        let bgMarkerColor = '#7c3aed';
        if (mp.category === 'posto') catIcon = '⛽';
        if (mp.category === 'restaurante') catIcon = '☕';
        if (mp.category === 'mirante') catIcon = '🌄';
        if (mp.category === 'minha_escolha') {
          catIcon = '⭐';
          bgMarkerColor = '#2563eb';
        }

        if (!vectorTripPinsReady && layerChanges.meetings) {
        const arrivedCount = mp.confirmedArrivedParticipantIds.length;
        const mpIcon = L.divIcon({
          className: 'meeting-point-marker',
          html: `
            <div style="
              background-color: ${bgMarkerColor};
              color: white;
              padding: 4px 8px;
              border-radius: 12px;
              font-size: 10px;
              font-weight: 700;
              display: inline-flex;
              align-items: center;
              gap: 4px;
              box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
              border: 2px solid white;
              white-space: nowrap;
            ">
              <span>${catIcon}</span>
              <span>${escapeHtml(mp.title)}</span>
              <span style="background: rgba(255,255,255,0.25); padding: 1px 4px; border-radius: 6px; font-size: 9px;">${arrivedCount} no local</span>
            </div>
          `,
          iconSize: [110, 28],
          iconAnchor: [55, 14]
        });

        const addressParts = [
          mp.street ? `${mp.street}${mp.number ? ', ' + mp.number : ''}` : '',
          mp.neighborhood || '',
          mp.city || '',
          mp.cep ? `CEP ${mp.cep}` : ''
        ].filter(Boolean).join(' · ');

        const m = L.marker([mp.coords[0], mp.coords[1]], { icon: mpIcon, zIndexOffset: 800 }).addTo(meetingGroup);
        m.bindPopup(`
          <div style="font-family: system-ui; max-width: 240px;">
            <div style="font-weight: bold; font-size: 13px; color: ${bgMarkerColor}; margin-bottom: 2px;">
              ${catIcon} Ponto de Encontro: ${escapeHtml(mp.title)}
            </div>
            ${addressParts ? `<div style="font-size: 10px; color: #334155; font-weight: 600; margin-bottom: 4px; background: #f1f5f9; padding: 3px 6px; border-radius: 6px;">📍 ${escapeHtml(addressParts)}</div>` : ''}
            <div style="font-size: 11px; color: #475569; margin-bottom: 6px;">${escapeHtml(mp.description || 'Ponto de parada e reagrupamento do comboio.')}</div>
            <div style="font-size: 11px; font-weight: 600; color: #059669;">
              ${arrivedCount > 0 ? `✓ ${arrivedCount} participante(s) confirmaram chegada` : 'Nenhum participante chegou ainda'}
            </div>
          </div>
        `);
        }
        bounds.push(mp.coords);
      });
    }

    // 7. Convoy participants are moved incrementally in dedicated layers.

    // Pontos reais de previsão Open-Meteo; nenhum polígono de radar inventado.
    if(showRainLayer && !vectorWeatherReady && layerChanges.weather)for(const point of visibleRainSamples(weatherPoints)){
      const direction=Number.isFinite(point.windDirectionDegrees) && point.windDirectionDegrees!>=0 &&
        point.windDirectionDegrees!<360 ? ` · direção ${Math.round(point.windDirectionDegrees!)}°` : '';
      L.marker(point.coords!,{title:`Previsão em ${point.locationName}`,icon:L.divIcon({
        className:'weather-forecast-marker',html:rainDropsSvgMarkup,
        iconSize:[44,44],iconAnchor:[22,22]
      })}).addTo(rainGroup).bindPopup(
        `<b>${escapeHtml(point.locationName)}</b><br>Previsão: ${escapeHtml(point.condition)} · ${point.tempC}°C<br>Chuva: ${point.rainProb}% · Vento: ${point.windKmH} km/h${direction} · ${escapeHtml(weatherDisplayTime(point))}${point.warning?`<br>${escapeHtml(point.warning)}`:''}<br>Fonte: Open-Meteo (não é radar ao vivo)`
      );
    }
    refreshRainAvoidanceRef.current?.();

    // Fit a NEW journey, never a different selection within the same set
    // of OSRM alternatives. The user controls zoom while comparing options.
    // Meeting/stops/weather updates also must not recenter the viewport.
    const geometryKey=mapRouteFitKey({
      origin:originCoords,destination:destinationCoords,
      routePath,alternatives:routeAlternatives
    });
    if(!shouldFitMapRoute(fittedGeometryRef.current,geometryKey,bounds.length>0))return;
    fittedGeometryRef.current=geometryKey;
    // Raster fallback follows the same camera policy as native MapLibre:
    // redraw a changed route without zooming out of active GPS navigation.
    if(!shouldAutoFitRouteCamera(navigationMode,
      !!userLiveCoords||!!lastFollowRef.current,followSuspendedRef.current))return;
    if (bounds.length > 1) {
      const sheetOverlay = roadStyle && routeAlternatives.length > 0;
      // The hybrid Leaflet camera remains the sole viewport owner.
      // The standalone MapLibre adapter accepts identical route padding.
      createHybridCameraPort(map).fitRoute(bounds as [number,number][],{
        topLeft:[36,70],
        bottomRight:[36,sheetOverlay?Math.min(360,Math.round(map.getSize().y*.46)):64],
        maxZoom:13
      });
    } else if(bounds.length===1){
      createHybridCameraPort(map).focus(bounds[0] as [number,number],12);
    }
  }, [
    originCoords,
    destinationCoords,
    destinationPinVisible,
    originLabel,
    destinationLabel,
    routePath,
    routeAlternatives,
    selectedRouteId,
    routeModality,
    stops,
    navigationMode,
    blueRoute,
    roadStyle,
    showRainLayer,
    weatherPoints,
    meetingPoints,
    vectorWeatherReady,
    vectorNavigationReady,
    vectorTripPinsReady,
    vectorRoutePaintReady,
    appearanceTheme,
    policeRoute
  ]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !navigationMode || !userLiveCoords) {
      if(map&&navigationMode&&!userLiveCoords&&lastFollowRef.current&&!followSuspendedRef.current)
        createHybridCameraPort(map).stop();
      if(!navigationMode)idleFollowRef.current?.reset();
      lastFollowRef.current = null;
      if (!navigationMode && followSuspendedRef.current){
        followSuspendedRef.current=false;
        cameraModeChangeRef.current?.('following');
      }
      return;
    }
    const motion=vectorNavigationReady?vectorNavigationController.current?.liveMotion():liveMotionRef.current?.snapshot();
    const target=motion?.target??userLiveCoords;
    const last = lastFollowRef.current;
    const changed = !last || followRefreshRef.current || Math.abs(last[0] - target[0]) + Math.abs(last[1] - target[1]) > (motion?1e-9:0.000009);
    if (!changed) return;
    if (!last && !followSuspendedRef.current) {
      const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
      if(!reducedMotion)fallbackCameraBusyUntilRef.current=performance.now()+NAVIGATION_ENTRY_MS;
      createHybridCameraPort(map).firstGpsFix(target,reducedMotion);
    } else if (followUser && !followSuspendedRef.current) {
      const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
      // Animated display frames pan the camera themselves (followArrowFrameRef).
      if(reducedMotion)createHybridCameraPort(map).follow(target,reducedMotion,motion?.durationMs);
    }
    lastFollowRef.current = target;
    followRefreshRef.current=false;
  }, [navigationMode, userLiveCoords,userGpsTimestamp,followUser,vectorNavigationReady]);

  return (
    <div className={`relative overflow-hidden ${className}`} data-map-engine="leaflet-fallback" data-role-theme={appearanceTheme}>
      {/* MAP CANVAS */}
      {tileError && <div role="alert" className="absolute left-3 right-3 top-[75px] z-[65] mx-auto max-w-[310px] rounded-xl border border-amber-200 bg-white/95 p-3 text-center text-xs text-slate-800 shadow-xl">
        O mapa não conseguiu carregar os blocos de imagem. Verifique sua conexão.
        <button type="button" className="ml-2 font-bold text-blue-700 underline" onClick={() => setTileRetryCount(count => count + 1)}>Tentar novamente</button>
      </div>}
      {selectedRoadAlert && <MapRoadAlertDialog alert={selectedRoadAlert} marker={alertMarker}
        busy={alertCheckBusy} error={alertCheckError} message={alertCheckMessage}
        onClose={()=>setSelectedRoadAlert(null)} onConfirm={present=>void checkRoadAlert(present)}/>}
      <div ref={mapContainerRef} className="isolate w-full h-full" />
      <MapTrafficControl port={trafficPort} navigation={navigationMode}
        location={userLiveCoords??originCoords??null}
        onRequestFullTraffic={()=>{
          const target=userLiveCoords??originCoords;
          const map=mapInstanceRef.current;
          if(!map||!target||!trafficPort)return;
          if(trafficPort.getZoom()<16||trafficPort.getViewportRadiusKm(target)>4.5)
            createHybridCameraPort(map).focus(target,Math.max(16,Math.ceil(map.getZoom())),true);
        }}/>
      {/* Postos são opcionais: falha na consulta não bloqueia a navegação nem cria avisos repetidos. */}
      {selectedToll && <TollModal key={`${selectedToll.id}:${tollSection}`} toll={selectedToll} vehicleType={tollVehicleType || 'car'} initialSection={tollSection} onClose={() => { setSelectedTollId(null); setCatalogToll(null); }} />}
      {selectedPlace && <PlaceModal {...selectedPlace} onClose={() => setSelectedPlace(null)} />}
      {feedbackPlace&&<PlaceFeedbackModal key={feedbackPlace.id} place={feedbackPlace} onClose={()=>setFeedbackPlace(null)}/>}
      {selectedStation && <FuelStationModal key={`${selectedStation}:${stationSection}:${stationMode}`} stationId={selectedStation} initialSection={stationSection} initialMode={stationMode} onClose={() => setSelectedStation(null)} />}

      {/* MAP STYLE SWITCHER CONTROL (Requirement: Colorido, Satélite, Relevo) */}
      {!navigationMode && !roadStyle && <div className="absolute bottom-5 left-4 z-30">
        <div className="relative">
          <button
            onClick={() => setShowStyleMenu(!showStyleMenu)}
            className="px-3 py-2 rounded-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200/90 dark:border-slate-800 shadow-xl text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2 hover:bg-slate-50 transition-colors cursor-pointer"
            title="Alterar visual do mapa"
          >
            <span>{TILE_PROVIDERS[currentStyle].icon}</span>
            <span className="hidden sm:inline">{TILE_PROVIDERS[currentStyle].name}</span>
            <Layers className="w-3.5 h-3.5 text-slate-400" />
          </button>

          {showStyleMenu && (
            <div className="absolute bottom-11 left-0 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl p-2 w-52 space-y-1 animate-in fade-in z-40">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2 py-1 block">
                Camadas do Mapa
              </span>
              {(Object.keys(TILE_PROVIDERS) as MapStyleType[]).map(key => {
                const opt = TILE_PROVIDERS[key];
                const isSelected = currentStyle === key;
                return (
                  <button
                    key={key}
                    onClick={() => {
                      setCurrentStyle(key);
                      setShowStyleMenu(false);
                    }}
                    className={`w-full px-2.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2.5 text-left transition-colors ${
                      isSelected
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 font-bold'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span>{opt.icon}</span>
                    <span className="flex-1">{opt.name}</span>
                    {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>}
    </div>
  );
};



const NativeNavigationMap=React.lazy(()=>import('./StandaloneNavigationMap').catch(()=>({
  default:function NativeLoadFailure({onUnavailable}:{onUnavailable:(style?:MapStyleType,viewport?:MapFallbackViewport)=>void}){
    useEffect(()=>{onUnavailable();},[onUnavailable]);return <></>;
  }
})));
/** All public maps use native MapLibre; the hybrid renderer remains available
 * as fallback when WebGL or the selected base cannot load. */
export const InteractiveMap:React.FC<InteractiveMapProps>=(props)=>{
  const [alertViewport,setAlertViewport]=useState<RoadAlertViewport|null>(null);
  const {alerts:viewportAlerts,reload:reloadViewportAlerts}=useViewportRoadAlerts(alertViewport);
  const roadClosures = useViewportRoadClosures(alertViewport);
  const mergedAlerts=useMemo(()=>{
    const reports=new Map<string,RoadAlert>();
    for(const alert of props.roadAlerts||[])reports.set(alert.id,alert);
    for(const alert of viewportAlerts)reports.set(alert.id,alert);
    return [...reports.values()];
  },[props.roadAlerts,viewportAlerts]);
  const updateViewport=React.useCallback((bounds:RoadAlertViewport)=>{
    setAlertViewport(previous=>{
      const round=(n:number)=>Math.round(n*1000);
      if(previous&&round(previous.south)===round(bounds.south)&&
        round(previous.north)===round(bounds.north)&&
        round(previous.west)===round(bounds.west)&&
        round(previous.east)===round(bounds.east))return previous;
      return bounds;
    });
  },[]);
  const onAlertUpdated=React.useCallback(()=>{
    reloadViewportAlerts();
    props.onRoadAlertUpdated?.();
  },[reloadViewportAlerts,props.onRoadAlertUpdated]);
  const mapProps={...props,roadAlerts:mergedAlerts,onRoadAlertUpdated:onAlertUpdated,roadClosures,
    onRoadAlertViewportChange:updateViewport};
  const [fallback,setFallback]=useState(false);
  const [fallbackStyle,setFallbackStyle]=useState<MapStyleType>();
  const [fallbackViewport,setFallbackViewport]=useState<MapFallbackViewport>();
  const latestProps=useRef(props);latestProps.current=props;
  const onUnavailable=React.useCallback((style?:MapStyleType,viewport?:MapFallbackViewport)=>{
    setFallbackStyle(style);
    setFallbackViewport(viewport);
    latestProps.current.onCameraModeChange?.(viewport?.mode??'following');
    setFallback(true);
  },[]);
  return <>
    {fallback ? <HybridInteractiveMap {...mapProps} initialStyle={fallbackStyle??props.initialStyle} resumeViewport={fallbackViewport}/> :
      <React.Suspense fallback={<div className={props.className || 'w-full h-full'} role="status" aria-label="Carregando mapa"/>}>
        <NativeNavigationMap {...mapProps} onUnavailable={onUnavailable}/>
      </React.Suspense>}
    {props.priceReminderPosition !== undefined && <PriceReminders position={props.priceReminderPosition}
      tolls={props.tolls} vehicleType={props.tollVehicleType} navigating={props.navigationMode}/>}
  </>;
};
