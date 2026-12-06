import React, { useMemo, useState } from 'react';
import {placeRouteCoordinates} from '../services/routeTarget';
import { Bookmark, ChevronRight, Clock3, Compass, LocateFixed, MapPin, Navigation, Plus, Search, X, Route, Users } from 'lucide-react';
import type { Vehicle, TripPlan } from '../types';
import type { Place } from '../types/admin';
import { TOURIST_PLACE_KINDS } from '../types/admin';
import {placeIconKind} from '../services/placeIconKind';
import type { LocationSelection, MandatoryStop } from '../types/itinerary';
import {fetchRouteChoices,choiceToTrip,type RoutePreference,type VerifiedRouteChoice} from '../services/routeChoices';
import { useDeviceLocation } from '../hooks/useDeviceLocation';
import {useTouristDiscoveryAnchor} from '../hooks/useTouristDiscoveryAnchor';
import {useMapAppearance} from '../hooks/useMapAppearance';
import {useMapIconDensity} from '../hooks/useMapIconDensity';
import { useGpsPermissionAction } from '../hooks/useGpsPermissionAction';
import { useNearbyPlaces } from '../hooks/useNearbyPlaces';
import { getCurrentDeviceLocation } from '../services/locationService';
import { getTouristTargetError, getTouristTargetWarning, parseTouristTarget } from '../services/touristTargetInput';
import { createRoadDraft, generateVerifiedTouristCircuit, recalculateDragRoute } from '../services/touristCircuit';
import {distanceBetweenKm} from '../services/gpsTracking';
import { GUEST_NAVIGATION_VEHICLE } from '../services/guestNavigationVehicle';
import { prepareRoadPreview } from '../services/itinerary';
import { requestTolls, tollBudgetPatch } from '../services/routeConditions';
import { useEffect } from 'react';
import { InteractiveMap } from './InteractiveMap';
import { SavedAddressesPanel } from './SavedAddressesPanel';
import { VoiceGuidanceControl } from './VoiceGuidanceControl';
import { LocationSearch } from './LocationSearch';
import { ManualStopsEditor } from './ManualStopsEditor';
import { PlacePreviewMap } from './PlacePreviewMap';
import { SearchResultsOverlay } from './SearchResultsOverlay';
import { houseNumberNotFoundMessage,searchLocations } from '../services/locationSearch';
import {rememberAddress,readAddressHistory} from '../services/addressMemory';
import {isStreetOnlyReference,isStreetAddressQuery,streetQueryForManualPin} from '../services/manualAddressPin';
import {ManualAddressMapPicker} from './ManualAddressMapPicker';
import { formatAddressDistance } from '../services/addressSuggestions';
import { useAuth } from '../contexts/AuthContext';
import {readSavedAddresses,matchSavedAddressOrigin,type SavedAddress} from '../services/savedAddresses';
import type {DeviceLocation} from '../services/locationService';
import { DestinationExplorer } from './DestinationExplorer';
import { draggedHomeSheetHeight, type HomeSheetStage } from '../services/homeSheetSizing';
import { destinationExploreKey } from '../services/destinationIdentity';
import { CreateConvoyModal } from './CreateConvoyModal';
import { ConvoyActionModal } from './ConvoyActionModal';
import { CreateTouristCircuitScreen } from './CreateTouristCircuitScreen';
import {TouristCategoryIcon} from './TouristCategoryIcon';
import { TripPreviewScreen } from './TripPreviewScreen';

interface NavigationHomeProps {
  activeTripInProgress?:boolean;
  currentVehicle: Vehicle | null;
  trips: TripPlan[];
  onStartTrip: (trip: TripPlan) => void;
  onSaveTrip: (trip: TripPlan) => void;
  onOpenAllTrips: () => void;
  onOpenAllSuggestions: () => void;
  onOpenProfile: () => void;
  onAdvancedPlanning: () => void;
  onViewTripDetails: (trip: TripPlan) => void;
  signedIn: boolean;
  onLogin: () => void;
  onCreateConvoy: (trip: TripPlan, title: string) => Promise<boolean>;
  onJoinConvoy: () => void;
}
type CircuitMode = 'km' | 'hours';
const touristKinds: readonly string[] = TOURIST_PLACE_KINDS;

export function NavigationHome(props: NavigationHomeProps) {
  const {theme:appearanceTheme}=useMapAppearance();
  const {mode:placeDensityMode}=useMapIconDensity();
  const {user}=useAuth();
  const [savedAddresses,setSavedAddresses]=useState<SavedAddress[]>(()=>readSavedAddresses(user?.id));
  useEffect(()=>{setSavedAddresses(readSavedAddresses(user?.id));},[user?.id]);
  const savedOriginName=React.useRef('Sua localização atual');
  const gps = useDeviceLocation(true, 'role-home');
  const locationAccess = useGpsPermissionAction(gps.retry);
  const liveCoords = gps.status === 'ready' ? gps.position?.coords : undefined;
  const [origin, setOrigin] = useState<LocationSelection>({name:''});
  const [useGps, setUseGps] = useState(true);
  const gpsTouristOrigin=useTouristDiscoveryAnchor(liveCoords);
  const touristOrigin=useGps?gpsTouristOrigin:origin.coords;
  const places = useNearbyPlaces(gpsTouristOrigin ? [gpsTouristOrigin] : [], Boolean(gpsTouristOrigin), 5,
    {keepNearbyWhileLoading:true});
  const recent = useMemo(() => [...props.trips].sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 5), [props.trips]);
  const suggested = useMemo(() => places.filter(place => touristKinds.includes(placeIconKind(place.kind,place.name))).slice(0,5), [places]);
  const [sheet, setSheet] = useState<'km'|'hours'|'destination'|null>(null);
  // Lista do campo Destino vazio: passeios perto do GPS primeiro, depois endereços usados antes.
  const destinationSuggestions = useMemo<LocationSelection[]>(() => {
    const nearby = suggested.map(place => ({id:place.id,name:place.name,address:place.address||undefined,
      coords:placeRouteCoordinates(place),category:place.kind}));
    const seen = new Set(nearby.map(place => place.name.toLowerCase()));
    const history = readAddressHistory().filter(place => place.coords && !seen.has(place.name.toLowerCase()));
    return [...nearby, ...history].slice(0, 8);
  }, [suggested, sheet]);
  const nearbyCircuitPlaces = useNearbyPlaces(touristOrigin?[touristOrigin]:[],Boolean(touristOrigin)&&Boolean(sheet==='km'||sheet==='hours'),120);
  const [lastCircuitMode,setLastCircuitMode] = useState<CircuitMode>('km');
  const [travelMode,setTravelMode] = useState<'car'|'motorcycle'>(props.currentVehicle?.type==='motorcycle'?'motorcycle':'car');
  useEffect(()=>{if(props.currentVehicle)setTravelMode(props.currentVehicle.type);},[props.currentVehicle?.id,props.currentVehicle?.type]);
  const navigationVehicle = props.currentVehicle?.type === travelMode
    ? props.currentVehicle : {...GUEST_NAVIGATION_VEHICLE, type:travelMode};
  const [preview, setPreview] = useState<TripPlan|null>(null);
  const [circuitPreviewId,setCircuitPreviewId] = useState<string|null>(null);
  const circuitHistory = React.useRef<[number,number][][]>([]);
  const circuitPlaceHistory = React.useRef<string[]>([]);
  const [mapEditing,setMapEditing]=useState(false);
  const [mapEditError,setMapEditError]=useState('');
  const [showCreateConvoy, setShowCreateConvoy] = useState(false);
  const [showConvoyActions, setShowConvoyActions] = useState(false);
  const [showDestMap, setShowDestMap] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [searchPlace,setSearchPlace] = useState<LocationSelection>({name:''});
  const [showSavedDestinations,setShowSavedDestinations]=useState(false);
  const [searchBusy,setSearchBusy] = useState(false);
  const [searchError,setSearchError] = useState('');
  const [showManualMap,setShowManualMap] = useState(false);
  const [manualReference,setManualReference]=useState<LocationSelection|null>(null);
  const searchGeneration = React.useRef(0);
  const searchRequest = React.useRef<AbortController|null>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const searchFormRef = React.useRef<HTMLFormElement>(null);
  const suggestionsRequest = React.useRef<AbortController|null>(null);
  const suggestionsTimeout = React.useRef<ReturnType<typeof setTimeout>|null>(null);
  const suppressedQuery = React.useRef('');
  const [addressSuggestions,setAddressSuggestions] = useState<LocationSelection[]>([]);
  const [suggestionsBusy,setSuggestionsBusy] = useState(false);
  const [suggestionsError,setSuggestionsError] = useState('');
  useEffect(()=>()=>{
    searchGeneration.current++;searchRequest.current?.abort();
    suggestionsRequest.current?.abort();
    if(suggestionsTimeout.current)clearTimeout(suggestionsTimeout.current);
  },[]);
  const cancelTypeahead = () => {
    if(suggestionsTimeout.current)clearTimeout(suggestionsTimeout.current);
    suggestionsTimeout.current=null;
    suggestionsRequest.current?.abort();suggestionsRequest.current=null;
    setSuggestionsBusy(false);setAddressSuggestions([]);setSuggestionsError('');
  };
  useEffect(()=>{
    const query=searchPlace.name.trim();
    if(query.length<3||query===suppressedQuery.current||searchPlace.coords)return;
    const timer=setTimeout(()=>{
      const controller=new AbortController();suggestionsRequest.current=controller;
      setSuggestionsBusy(true);setSuggestionsError('');
      void searchLocations(query,liveCoords,controller.signal).then(result=>{
        if(!controller.signal.aborted){
          setAddressSuggestions((result.results.length?result.results:result.streetResults).slice(0,8));
          if(!result.results.length&&!result.streetResults.length)setSuggestionsError(result.unmatchedHouseNumber
            ?houseNumberNotFoundMessage(result.unmatchedHouseNumber):'Nenhum endereço encontrado. Inclua bairro ou cidade.');
        }
      }).catch(error=>{if(!controller.signal.aborted){setAddressSuggestions([]);setSuggestionsError(error.message);}})
        .finally(()=>{
          if(suggestionsRequest.current===controller){suggestionsRequest.current=null;setSuggestionsBusy(false);}
        });
    },550);
    suggestionsTimeout.current=timer;
    // GPS ticks must not restart a text query or repeatedly call the provider.
    return ()=>{clearTimeout(timer);suggestionsRequest.current?.abort();};
  },[searchPlace.name]);
  const [mapTarget,setMapTarget] = useState<LocationSelection|null>(null);
  const [displayRoute,setDisplayRoute] = useState<{origin:[number,number];options:VerifiedRouteChoice[];selectedId:string}|null>(null);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const dragStart = React.useRef<number|null>(null);
  const swallowNextClick = React.useRef(false);
  const [dragOffset,setDragOffset]=useState(0);
  const finishPanelDrag = (event:React.PointerEvent<HTMLDivElement>) => {
    if(dragStart.current===null)return;
    const delta=event.clientY-dragStart.current;
    dragStart.current=null;
    setDragOffset(0);
    if(Math.abs(delta)<38)return;
    swallowNextClick.current=true;
    // The click synthesized after pointerup is swallowed, not the next tap.
    window.setTimeout(()=>{swallowNextClick.current=false;},0);
    if(delta>0){if(sheetExpanded)setSheetExpanded(false);else setCollapsed(true);}
    else{if(collapsed)setCollapsed(false);else setSheetExpanded(true);}
  };
  // Apenas a alça inicia o gesto do painel.
  const startPanelDrag = (event:React.PointerEvent<HTMLDivElement>)=>{
    if(!event.isPrimary)return;
    const target=event.target as HTMLElement;
    if(!target.closest('[data-panel-grip]'))return;
    dragStart.current=event.clientY;
    swallowNextClick.current=false;
    target.closest('[data-panel-grip]')?.setPointerCapture(event.pointerId);
  };
  useEffect(()=>{
    const close=(event:Event)=>{
      if(showDestMap){(event as CustomEvent).preventDefault();setShowDestMap(false);return;}
      if(showCreateConvoy){(event as CustomEvent).preventDefault();setShowCreateConvoy(false);return;}
      if(showConvoyActions){(event as CustomEvent).preventDefault();setShowConvoyActions(false);return;}
      if(sheet || preview){(event as CustomEvent).preventDefault();closeSheet();return;}
      if(mapTarget){(event as CustomEvent).preventDefault();setMapTarget(null);setDisplayRoute(null);setCollapsed(false);return;}
      if(!collapsed){(event as CustomEvent).preventDefault();setCollapsed(true);}
    };
    window.addEventListener('rdv:close-overlay',close);
    return()=>window.removeEventListener('rdv:close-overlay',close);
  },[sheet,preview,mapTarget,collapsed,showCreateConvoy,showConvoyActions,showDestMap]);
  const [centerRequest,setCenterRequest] = useState(0);
  const centeredOnce=React.useRef(false);
  useEffect(()=>{if(liveCoords && !centeredOnce.current){centeredOnce.current=true;setCenterRequest(value=>value+1);}},[liveCoords?.[0],liveCoords?.[1]]);
  const [km, setKm] = useState('20'), [hours, setHours] = useState('2');
  const [tripType, setTripType] = useState<'round_trip'|'one_way'>('round_trip');
  // Show real catalog POIs near GPS before generating the selected distance/time.
  // These distances are straight-line hints only; the selected route uses OSRM.
  const [selectedNearbyIds,setSelectedNearbyIds]=useState<string[]>([]);
  const toggleNearby=(id:string)=>setSelectedNearbyIds(current=>current.includes(id)?current.filter(v=>v!==id):current.length<3?[...current,id]:current);
  const nearbySuggestions=useMemo(()=>{
    if(!touristOrigin)return [];
    const mode=sheet==='hours'?'hours':'km';
    const amount=parseTouristTarget(mode==='km'?km:hours) || 20;
    const approxKm=mode==='km'?amount:amount*45;
    const radius=Math.max(3,Math.min(120,approxKm*(tripType==='round_trip'?0.48:0.92)));
    return nearbyCircuitPlaces
      .filter(p=>p.active&&touristKinds.includes(placeIconKind(p.kind,p.name))&&Number.isFinite(p.lat)&&Number.isFinite(p.lng))
      .map(p=>({id:p.id,name:p.name,kind:p.kind,distanceKm:distanceBetweenKm(touristOrigin,[p.lat,p.lng])}))
      .filter(p=>p.distanceKm<=radius)
      .sort((a,b)=>a.distanceKm-b.distanceKm).slice(0,12);
  },[nearbyCircuitPlaces,touristOrigin?.[0],touristOrigin?.[1],km,hours,tripType,sheet]);
  const completedTrips=useMemo(()=>[...props.trips]
    .filter(trip=>trip.status==='completed' && (trip.planningLimits?.mode==='km'||trip.planningLimits?.mode==='hours'))
    .sort((a,b)=>Date.parse(b.completedAt||b.createdAt)-Date.parse(a.completedAt||a.createdAt)),[props.trips]);
  const visitedWaypoints=useMemo(()=>completedTrips
    .map(trip=>trip.waypointOrder)
    .filter((waypoints):waypoints is [number,number][]=>Array.isArray(waypoints)&&
      waypoints.length>=2&&waypoints.length<=6).slice(0,5),[completedTrips]);
  const visitedPlaceIds=useMemo(()=>[...new Set(completedTrips.flatMap(trip=>[
    ...(trip.acceptedSuggestions||[]).map(s=>s.location?.id).filter((id):id is string=>typeof id==='string'),
    ...(trip.stops||[]).flatMap(stop=>{
      const match=stop.sourceUrl?.match(/openstreetmap[.]org[/](node|way|relation)[/]([0-9]+)/);
      return match?[`osm:${match[1]}:${match[2]}`]:[];
    })
  ]))].slice(0,40),[completedTrips]);
  const [preference, setPreference] = useState<'tranquila'|'curvas'|'cidades'>('tranquila');
  const [dest, setDest] = useState<LocationSelection>({name:''});
  const [destStops, setDestStops] = useState<MandatoryStop[]>([]);
  const [destinationRoutePreference,setDestinationRoutePreference] = useState<RoutePreference>('fast');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  // Carrega pedágios após abrir a prévia, sem confundir ausência de dados com rota sem cobrança.
  useEffect(() => {
    if (!preview || preview.routePath.length < 2 || !props.currentVehicle || preview.tolls?.length) return;
    const controller = new AbortController();
    void requestTolls(preview, props.currentVehicle.type, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setPreview(current => current?.id === preview.id ? { ...current, ...tollBudgetPatch(current, result) } : current);
      })
      .catch(() => { /* Sem dados: não mostrar faixa amarela nem inventar preço. */ });
    return () => controller.abort();
  }, [preview?.id, props.currentVehicle?.type]);

  const showSheet = (value:'km'|'hours'|'destination') => {
    if(busy)return;
    if (!sheet && value === 'destination') {setDestinationRoutePreference('fast');setDestStops([]);}
    setError('');setSheet(value);
    if(value==='km'||value==='hours') {circuitHistory.current=[];circuitPlaceHistory.current=[];setSelectedNearbyIds([]);}
  };
  const closeSheet = () => { if (busy) return; setSheet(null);setPreview(null);setError(''); };
  const currentValue = sheet === 'km' ? km : hours;
  const validation = sheet === 'km' || sheet === 'hours' ? getTouristTargetError(sheet, currentValue) : '';
  const warning = sheet === 'km' || sheet === 'hours' ? getTouristTargetWarning(sheet, currentValue) : '';
  const gpsCoordinates = async (): Promise<[number,number]> => {
    // A position may only identify a saved origin when fresh, accurate and
    // stationary. Otherwise keep real GPS coordinates, never a guessed address.
    const choose=(fix:DeviceLocation):[number,number]=>{
      const match=user?matchSavedAddressOrigin(fix,savedAddresses):null;
      savedOriginName.current=match?.label??'Sua localização atual';
      return match?.coords??fix.coords;
    };
    const tracked = gps.status === 'ready' ? gps.position : null;
    if (tracked && Date.now() - tracked.timestamp >= -5000
      && Date.now() - tracked.timestamp < 30000 && tracked.accuracyMeters <= 100) {
      return choose(tracked);
    }
    const position = await getCurrentDeviceLocation();
    if (position.accuracyMeters > 150) throw new Error('O sinal GPS está impreciso. Tente novamente em local aberto.');
    return choose(position);
  };
  const goToMapMarker=async(target:{id:string;name:string;coords:[number,number]})=>{
    if(props.activeTripInProgress){
      selectMapTarget({name:target.name,coords:target.coords});
      return;
    }
    if(busy)return;
    setBusy(true);setError('');
    try{
      const from=await gpsCoordinates();
      const choices=await fetchRouteChoices(from,target.coords,undefined,'fast');
      if(!choices.length)throw new Error('Nenhuma rota rodoviária encontrada para esse destino.');
      const trip=choiceToTrip(choices[0],navigationVehicle,from,{name:target.name,coords:target.coords},savedOriginName.current);
      props.onStartTrip(trip);
    }catch(err){
      setError((err as Error).message);
      setCollapsed(false);setSheetExpanded(false);
    }finally{setBusy(false);}
  };
  const submitCircuit = async (regenerate = false) => {
    const selectedMode = regenerate ? lastCircuitMode : sheet;
    if (busy || (selectedMode !== 'km' && selectedMode !== 'hours') ||
      (regenerate && (!preview || preview.id !== circuitPreviewId))) return;
    const mode = selectedMode as CircuitMode;
    const value = mode === 'km' ? km : hours;
    const issue = getTouristTargetError(mode,value);
    if (issue) {setError(issue);return;}
    const target = parseTouristTarget(value);
    if (target === null) return;
    setError('');setBusy(true);
    try {
      const coords = useGps ? await gpsCoordinates() : origin.coords;
      if(!coords)throw new Error('Escolha uma origem para o rolê.');
      const interests = preference === 'curvas' ? ['panoramico','natureza'] :
        preference === 'cidades' ? ['museus','historico'] : [];
      // A navegação turística é pública: nenhum login ou veículo salvo é exigido.
      // Sem veículo, a rota é real e navegável; consumo não é estimado.
      const avoided = regenerate ? circuitHistory.current : [];
      const trip = await generateVerifiedTouristCircuit({ mode, target, tripType,
        originName:useGps?savedOriginName.current:origin.name,originCoords:coords,
        interests,selectedPlaceIds:selectedNearbyIds,avoidWaypoints:avoided,
        visitedWaypoints,visitedPlaceIds,
        excludePlaceIds:regenerate?circuitPlaceHistory.current:[],
        vehicle:navigationVehicle });
      if (trip.routePath.length < 2 || trip.routingSource !== 'OSRM') {
        throw new Error('Não foi possível encontrar uma rota rodoviária válida. Tente novamente.');
      }
      // Atualiza o histórico somente após receber uma rota rodoviária válida.
      // Se esgotarem as alternativas, a prévia anterior permanece intacta.
      circuitHistory.current = [...avoided,...(trip.waypointOrder?.length ? [trip.waypointOrder] : [])].slice(-5);
      circuitPlaceHistory.current=[...new Set([...(regenerate?circuitPlaceHistory.current:[]),
        ...(trip.acceptedSuggestions||[]).map(stop=>stop.location.id).filter((id):id is string=>typeof id==='string')])].slice(-15);
      setLastCircuitMode(mode);
      setCircuitPreviewId(trip.id);
      setSheet(null);
      setPreview(trip);
    } catch (err) {setError((err as Error).message);} finally {setBusy(false);}
  };
  const editPreviewRoute=async(position:[number,number])=>{
    if(!preview || busy || mapEditing)return;
    setMapEditError('');setMapEditing(true);
    const current=preview;
    try{
      const altered=await recalculateDragRoute(current,position,navigationVehicle);
      setPreview(existing=>existing?.id===current.id?altered:existing);
    }catch(err){setMapEditError((err as Error).message);}
    finally{setMapEditing(false);}
  };
  const submitDestination = async () => {
    if (busy || !dest.coords || (!useGps && !origin.coords)) return;
    setError('');setBusy(true);
    try {
      if (destStops.some(stop => !stop.location.id || !stop.location.coords))
        throw new Error('Pesquise e escolha um local real para cada parada, ou remova a parada vazia.');
      const originCoords = useGps ? await gpsCoordinates() : origin.coords!;
      if (destStops.length) {
        // Paradas intermediárias: origem → paradas (na ordem escolhida) → destino.
        const draft = {...createRoadDraft({originName:useGps?savedOriginName.current:origin.name,originCoords,
          destinationName:dest.name,destinationCoords:dest.coords,vehicle:navigationVehicle,circular:false,
          limits:{mode:'destination'}}),manualStops:destStops};
        const trip = await prepareRoadPreview(draft, navigationVehicle);
        setSheet(null); setPreview(trip);
        return;
      }
      const choices=await fetchRouteChoices(originCoords,dest.coords,undefined,destinationRoutePreference);
      const choice=choices[0];
      if(!choice)throw new Error('Nenhuma rota rodoviária encontrada para esse destino.');
      const trip=choiceToTrip(choice,navigationVehicle,originCoords,{name:dest.name,coords:dest.coords},
        useGps?savedOriginName.current:origin.name);
      if(destinationRoutePreference==='tourist'&&(choice.kind==='fast'||choice.kind==='alternative')){
        trip.routeWarnings=[...(trip.routeWarnings||[]),
          'Nenhuma alternativa turística verificada para este trajeto. Exibindo a rota mais rápida disponível.'];
      }
      setSheet(null); setPreview(trip);
    } catch (err) {setError((err as Error).message);} finally {setBusy(false);}
  };
  const suggestDestination = async (place:Place) => {
    if(busy)return;
    setBusy(true);setError('');
    try {
      const originCoords = await gpsCoordinates();
      const draft = createRoadDraft({originName:savedOriginName.current,originCoords,
        destinationName:place.name,destinationCoords:placeRouteCoordinates(place),
        vehicle:navigationVehicle,circular:false,limits:{mode:'destination'}});
      const trip = await prepareRoadPreview(draft, navigationVehicle);
      setPreview(trip);
    } catch(err) {setError((err as Error).message);} finally {setBusy(false);}
  };
  const selectMapTarget = (place:LocationSelection) => {
    rememberAddress(place,searchInputRef.current?.value||searchPlace.name||place.address||place.name);
    suppressedQuery.current=place.name;cancelTypeahead();
    setShowSavedDestinations(false);
    setSearchPlace(place);
    if (!place.coords) return;
    // Fecha o teclado antes de revelar o mapa e as opções de rotas.
    searchInputRef.current?.blur();
    setMapTarget(place);setDisplayRoute(null);setSheet(null);setSheetExpanded(false);setCollapsed(true);setError('');setSearchError('');
  };
  const openStreetPicker=(reference?:LocationSelection)=>{
    searchInputRef.current?.blur();cancelTypeahead();
    searchRequest.current?.abort();searchRequest.current=null;
    setSearchBusy(false);setSearchError('');
    setManualReference(reference??null);setShowManualMap(true);
  };
  const chooseSearchPlace=(place:LocationSelection)=>{
    if(isStreetOnlyReference(place)){openStreetPicker(place);return;}
    selectMapTarget(place);
  };
  const submitQuickSearch = async () => {
    // Read the committed input too: Android IME can submit before React has
    // rendered its final onChange (especially after choosing a suggestion).
    const query=(searchInputRef.current?.value??searchPlace.name).trim();
    if(query.length<3){setSearchError('Digite pelo menos 3 caracteres do destino.');return;}
    suppressedQuery.current=query;cancelTypeahead();
    if(searchRequest.current)return;
    const generation=++searchGeneration.current;
    const controller=new AbortController();searchRequest.current=controller;
    searchInputRef.current?.blur();
    setSearchBusy(true);setSearchError('');
    try {
      const result=await searchLocations(query,liveCoords,controller.signal);
      if(generation!==searchGeneration.current)return;
      const found=(isStreetAddressQuery(query)?result.results.find(isStreetOnlyReference):undefined)??result.results.find(place=>place.coords && place.coords.length===2 && place.coords.every(Number.isFinite));
      if(found){chooseSearchPlace(found);return;}
      if(isStreetAddressQuery(query)||result.streetResults.length>0){
        openStreetPicker(result.streetResults[0]);return;
      }
      throw new Error(result.unmatchedHouseNumber?houseNumberNotFoundMessage(result.unmatchedHouseNumber)
        :'Nenhum destino encontrado. Informe também a cidade ou um endereço mais completo.');
    }catch(err){if(generation===searchGeneration.current)setSearchError((err as Error).message);}
    finally{if(searchRequest.current===controller)searchRequest.current=null;if(generation===searchGeneration.current)setSearchBusy(false);}
  };
  const stepValue = (increase:boolean) => {
    const amount = sheet === 'km' ? 1 : 0.5;
    const n = Math.max(sheet === 'km' ? 1 : 0.1,(parseTouristTarget(currentValue) || 0) + (increase ? amount : -amount));
    if(sheet === 'km')setKm(String(n));else setHours(String(n));
  };
  const changeOriginMode = (gpsEnabled:boolean) => {
    setUseGps(gpsEnabled);
    setSelectedNearbyIds([]);
    setError('');
  };
  const originControls = <>
    <label className="flex items-center gap-2 text-sm min-h-11">
      <input type="checkbox" checked={useGps} disabled={busy}
        onChange={event=>changeOriginMode(event.target.checked)}/> Sair da minha localização (GPS)
    </label>
    {useGps && gps.error && <button type="button" disabled={busy}
      onClick={()=>changeOriginMode(false)} className="min-h-11 text-sm font-bold text-blue-700 underline">
      Escolher ponto de partida
    </button>}
    {!useGps && <LocationSearch label="Origem" value={origin} bias={liveCoords} allowManualPin
      onChange={value=>{setOrigin(value);setSelectedNearbyIds([]);setError('');}}/>}
  </>;
  const sheetStage:HomeSheetStage=collapsed?'collapsed':sheetExpanded?'expanded':'resting';
  const sheetDragHeight=draggedHomeSheetHeight(sheetStage,dragOffset);
  // Controles ancorados à área do mapa, nunca à altura nem ao arraste do painel.
  return <div className="relative bg-[#eaf0ef] h-[100dvh] overflow-hidden rdv-navigation-screen" data-role-theme={appearanceTheme} aria-label="Início do RUAVO">
    <div className="absolute inset-0 rdv-flat-map">
      <InteractiveMap roadStyle touristHighlights followUser={false} placeDensityMode={placeDensityMode} userLiveCoords={liveCoords} userLastKnownCoords={gps.lastKnownPosition?.coords}
        priceReminderPosition={gps.status==='ready'?gps.position:null} tollVehicleType={travelMode}
        userHeadingDegrees={gps.status==='ready'?gps.position?.headingDegrees:null}
        userSpeedMetersPerSecond={gps.status==='ready'?gps.position?.speedMetersPerSecond:null} onSelectCoordinates={()=>{setCollapsed(true);setSheetExpanded(false);}}
        onGoToPlace={place=>void goToMapMarker(place)}
        destinationCoords={mapTarget?.coords} destinationLabel={mapTarget?.name}
        focusedCoords={mapTarget?.coords} originCoords={displayRoute?.origin} routePath={displayRoute?.options.find(choice=>choice.id===displayRoute?.selectedId)?.routePath || []}
        routeAlternatives={displayRoute?.options || []} selectedRouteId={displayRoute?.selectedId}
        onSelectRoute={id=>setDisplayRoute(current=>current?{...current,selectedId:id}:current)}
        blueRoute centerOnUserRequest={centerRequest} showFuelStations className="w-full h-full" />
    </div>

    <div className="rdv-figma-home-modes" role="group" aria-label="Modalidade de transporte">
      <button type="button" aria-pressed={travelMode==='car'}
        className={`rdv-figma-mode ${travelMode==='car'?'is-current':''}`}
        onClick={()=>setTravelMode('car')}><Navigation size={15}/> Carro</button>
      <button type="button" aria-pressed={travelMode==='motorcycle'}
        className={`rdv-figma-mode ${travelMode==='motorcycle'?'is-current':''}`}
        onClick={()=>setTravelMode('motorcycle')}><Navigation size={15}/> Moto</button>
    </div>
        {/* Coluna fixada à área do mapa; o sheet sobe por cima sem deslocá-la. */}
    <div aria-label="Controles de localização e som no início"
      className="rdv-home-map-right-controls">
      <button type="button" aria-label="Atualizar GPS" onClick={()=>{if(gps.status==='ready'){setCenterRequest(value=>value+1);}else{void locationAccess.request().then(granted=>{if(granted)setCenterRequest(value=>value+1);});}}}
        className="w-14 h-14 rounded-full shadow-[0_4px_18px_rgba(15,23,42,.16)] bg-white text-blue-700 border border-slate-200 flex items-center justify-center">
        <LocateFixed size={22} aria-hidden="true"/>
      </button>
      <VoiceGuidanceControl guidance={null} variant="map"/>
    </div>
    <div data-testid="home-main-sheet"
      onPointerDown={startPanelDrag}
      onPointerMove={event=>{if(dragStart.current!==null)setDragOffset(Math.max(-180,Math.min(260,event.clientY-dragStart.current)));}}
      onPointerUp={finishPanelDrag}
      onPointerCancel={()=>{dragStart.current=null;setDragOffset(0);}}
      onLostPointerCapture={()=>{if(dragStart.current!==null){dragStart.current=null;setDragOffset(0);}}}
      // Only the height changes during a gesture: bottom:0 stays anchored.
      style={{height:sheetDragHeight,transitionDuration:dragOffset?'0ms':undefined}}
      className={`rdv-figma-home-sheet absolute bottom-0 inset-x-0 ${sheetExpanded?'z-[51]':'z-30'} overflow-hidden flex flex-col transition-[height] duration-300 ease-out rdv-home-sheet ${collapsed?'h-[64px]':sheetExpanded?'h-[82dvh]':dragOffset?'':'h-[clamp(304px,42dvh,365px)]'}`}>
      <button type="button" aria-label={collapsed?'Expandir início':'Recolher para explorar o mapa'} onClick={()=>{if(swallowNextClick.current){swallowNextClick.current=false;return;}if(sheetExpanded)setSheetExpanded(false);else setCollapsed(c=>!c);}}
        data-panel-grip
        aria-expanded={!collapsed}
        style={{touchAction:'none'}}
        className="mx-auto w-full min-h-11 flex items-center justify-center shrink-0 cursor-grab active:cursor-grabbing select-none" >
        <span className="bg-slate-300 rounded-full w-11 h-1.5"/>
      </button>
      {!collapsed && <div data-panel-scroll className="rdv-figma-sheet-content flex-1 min-h-0 w-full max-w-xl mx-auto overflow-y-auto overscroll-contain px-5 sm:px-5 pb-8 space-y-5">
        {(gps.error || locationAccess.help) && <div role="alert" className="bg-amber-50 p-3 rounded-xl text-xs text-amber-900 space-y-2">
          <p>{gps.error}</p>
          {locationAccess.help && <p className="font-medium">{locationAccess.help}</p>}
          <button type="button" disabled={locationAccess.requesting}
            className="underline font-bold disabled:opacity-50" onClick={()=>void locationAccess.request()}>
            {locationAccess.requesting?'Solicitando GPS...':'Permitir localização'}
          </button>
        </div>}
        {error && <p role="alert" className="bg-rose-50 p-3 rounded-xl text-xs text-rose-700">{error}</p>}
        <section className="space-y-3">
          <div>
            <h2 className="flex items-center gap-2.5 text-[21px] font-bold tracking-[-.045em] text-slate-950">
              <img src="/ruavo-logo.png" alt="" aria-hidden="true" width={36} height={36}
                className="h-9 w-9 shrink-0 rounded-xl object-contain"/>
              <span className="min-w-0">RUAVO <span className="block text-[11px] font-medium tracking-normal text-slate-600">Muito além da rota.</span></span>
            </h2>
          </div>
          <div className="rdv-home-destination-search" data-testid="home-inline-destination-search">
          <form ref={searchFormRef} role="search" aria-label="Busca rápida de destinos" aria-busy={searchBusy}
          onSubmit={event=>{event.preventDefault();void submitQuickSearch();}}
          className="rdv-figma-home-search">
          <Search size={21} strokeWidth={2} className="shrink-0 text-slate-600" aria-hidden="true"/>
          <input ref={searchInputRef} type="search" enterKeyHint="search" autoComplete="off" maxLength={150}
            aria-label="Para onde quer ir?" placeholder="Buscar destino ou lugar" value={searchPlace.name}
            onChange={event=>{setShowSavedDestinations(false);cancelTypeahead();suppressedQuery.current='';searchGeneration.current++;searchRequest.current?.abort();searchRequest.current=null;setSearchBusy(false);setSearchError('');setShowManualMap(false);setSearchPlace({name:event.target.value});}}
            onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();void submitQuickSearch();}}}
            onFocus={()=>{setCollapsed(false);setSheetExpanded(true);}}
            className="flex-1 min-w-0 bg-transparent outline-none text-sm font-medium text-slate-900 placeholder:text-slate-600"/>
          <button type="button" aria-label="Pesquisar destino" onClick={()=>void submitQuickSearch()} disabled={searchBusy || searchPlace.name.trim().length<3}
            className="w-11 h-11 shrink-0 rounded-xl text-blue-600 disabled:text-slate-400 flex items-center justify-center">
            {searchBusy?<span className="text-xs font-bold">...</span>:<ChevronRight size={20}/>}
          </button>
        </form>
          {!mapTarget&&streetQueryForManualPin(searchPlace.name)&&
            <button type="button" onClick={()=>openStreetPicker()}
              className="mt-2 text-sm text-blue-700 font-semibold underline underline-offset-2">
              Não sabe o número? Marcar endereço no mapa
            </button>}
          {/* Acessos rápidos sempre visíveis logo abaixo da busca, sem abrir o painel. */}
          <div className="mt-2 flex items-center gap-2 min-w-0" data-testid="home-saved-shortcuts">
            <button type="button" aria-label="Salvos" aria-expanded={showSavedDestinations}
              aria-controls="rdv-home-saved-destinations"
              onClick={()=>{
                searchInputRef.current?.blur();
                cancelTypeahead();
                setCollapsed(false);setSheetExpanded(true);
                setShowSavedDestinations(value=>!value);
              }}
              className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3 text-[13px] font-bold transition-colors
                ${showSavedDestinations?'border-blue-600 bg-blue-600 text-white':'border-blue-100 bg-blue-50 text-blue-700'}`}>
              <Bookmark size={17} strokeWidth={2} aria-hidden="true"/> Salvos
            </button>
            <div role="group" aria-label="Locais salvos" data-testid="home-saved-places"
              className="min-w-0 flex-1 flex items-center gap-2 overflow-x-auto overscroll-x-contain py-1 touch-pan-x">
              {savedAddresses.map(item=><button key={item.id} type="button" title={item.address}
                aria-label={`Ir para ${item.label}`}
                onClick={()=>selectMapTarget({name:item.label,address:item.address,coords:item.coords})}
                className="inline-flex min-h-10 max-w-[140px] shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-[12px] font-semibold text-slate-800 shadow-sm active:bg-blue-50">
                <MapPin size={15} className="shrink-0 text-blue-600" aria-hidden="true"/>
                <span className="truncate">{item.label}</span>
              </button>)}
              {!savedAddresses.length&&<span className="shrink-0 text-[12px] text-slate-500">
                {user?'Nenhum local salvo':'Entre para salvar lugares'}
              </span>}
              <button type="button" aria-label="Gerenciar locais salvos" title="Adicionar ou organizar salvos"
                onClick={()=>{
                  searchInputRef.current?.blur();
                  cancelTypeahead();
                  setCollapsed(false);setSheetExpanded(true);
                  setShowSavedDestinations(true);
                }}
                className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl border border-blue-100 bg-blue-50 text-blue-700 active:bg-blue-100">
                <Plus size={18} aria-hidden="true"/>
              </button>
            </div>
          </div>
          {showSavedDestinations&&<div id="rdv-home-saved-destinations" role="region"
            aria-label="Endereços salvos na busca" className="mt-2 rounded-2xl border border-blue-100 bg-slate-50 p-3">
            <SavedAddressesPanel
              gps={gps.status==='ready'?gps.position:null}
              onChanged={setSavedAddresses}
              onSelect={selectMapTarget}/>
          </div>}
          <SearchResultsOverlay anchorRef={searchFormRef}
            visible={searchBusy||Boolean(searchError)||(!mapTarget&&(suggestionsBusy||Boolean(suggestionsError)||addressSuggestions.length>0))}
            onDismiss={()=>{cancelTypeahead();setSearchError('');}}>
              {searchBusy&&<p role="status" className="text-sm text-slate-700 p-3 font-semibold">Pesquisando endereço...</p>}
              {searchError&&<p role="alert" className="text-sm text-rose-700 bg-rose-50 p-3">{searchError}</p>}
              {!searchBusy&&!searchError&&suggestionsBusy&&<p role="status" className="text-xs text-slate-500 p-3">Buscando sugestões...</p>}
              {!searchBusy&&!searchError&&suggestionsError&&<p role="status" className="text-xs text-slate-600 p-3">{suggestionsError}</p>}
              {!searchBusy&&!searchError&&addressSuggestions.length>0&&<div role="group" aria-label="Sugestões de endereços" className="divide-y">
                {addressSuggestions.map((place,index)=><button key={place.id??index} type="button"
                  onClick={()=>chooseSearchPlace(place)} aria-label={`Escolher destino ${place.name}${place.address?`, ${place.address}`:''}`}
                  className="block w-full text-left px-3 py-2.5 hover:bg-blue-50">
                  <strong className="block truncate text-sm text-slate-900">{place.name}</strong>
                  <small className="block line-clamp-2 text-xs leading-relaxed text-slate-500">{place.address}</small>
                  {isStreetOnlyReference(place)&&<small className="block font-semibold text-blue-700">Selecionar ponto nesta rua</small>}
                  {place.coords&&gps.status==='ready'&&<small className="text-blue-700">{formatAddressDistance(place.coords,gps.position)}</small>}
                </button>)}
              </div>}
          </SearchResultsOverlay>
          {showManualMap&&<ManualAddressMapPicker query={searchPlace.name} bias={liveCoords} reference={manualReference??undefined}
            onCancel={()=>setShowManualMap(false)}
            onConfirm={place=>{setShowManualMap(false);selectMapTarget(place);}}/>}
        </div>
          <h3 className="text-[13px] font-bold text-slate-700">Planejar trajeto</h3>
          <button type="button" aria-label="Rota com origem e destino" onClick={()=>showSheet('destination')} className="w-full text-left bg-white border border-blue-200 rounded-[18px] p-3 flex items-center gap-3">
            <Route size={22} className="text-blue-700 shrink-0"/><span className="flex-1"><strong className="block text-sm text-slate-900">Rota com origem e destino</strong><small className="text-slate-600">Ponto A → B</small></span><ChevronRight size={17}/>
          </button>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={()=>showSheet('km')} aria-label="Por distância — Escolher KM" className="rdv-figma-card">
              <span className="rdv-figma-card-icon"><Route size={19} strokeWidth={1.6}/><ChevronRight size={17} className="-rotate-45"/></span>
              <strong className="rdv-figma-card-title">Por distância</strong>
            </button>
            <button type="button" onClick={()=>showSheet('hours')} aria-label="Por tempo — Escolher horas" className="rdv-figma-card">
              <span className="rdv-figma-card-icon"><Clock3 size={20} strokeWidth={1.6}/><ChevronRight size={17} className="-rotate-45"/></span>
              <strong className="rdv-figma-card-title">Por tempo</strong>
            </button>
          </div>
          <button type="button" aria-label="Comboio" onClick={()=>setShowConvoyActions(true)}
            className="w-full text-left bg-white border border-blue-200 rounded-[18px] p-3.5 flex items-center gap-3 shadow-[0_2px_8px_rgba(15,23,42,.035)]">
            <span className="w-10 h-10 flex items-center justify-center rounded-full bg-blue-50 text-blue-700"><Users size={21} strokeWidth={1.9}/></span>
            <span className="flex-1"><strong className="text-[13px] block text-slate-900">Comboio</strong></span><ChevronRight size={17} className="text-slate-400"/>
          </button>
        </section>
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-3"><h2 className="text-[16px] font-extrabold tracking-tight text-slate-950">Viagens recentes</h2><button type="button" className="text-blue-600 text-xs font-semibold shrink-0" onClick={props.onOpenAllTrips}>Ver todas <ChevronRight size={14} className="inline"/></button></div>
          {recent.length===0 && <p className="text-xs bg-slate-50 text-slate-500 rounded-2xl p-4">Seus passeios aparecerão aqui quando você criar uma rota.</p>}
          {recent.map(trip=><button type="button" key={trip.id} onClick={()=>setPreview(trip)} className="w-full p-3 border rounded-[18px] border-slate-200 bg-white shadow-[0_2px_7px_rgba(15,23,42,.035)] flex gap-3 text-left items-center min-h-[68px]">
            <span className="w-12 h-12 bg-blue-50 rounded-[13px] text-blue-600 flex shrink-0 items-center justify-center"><MapPin size={23}/></span>
            <span className="flex-1 min-w-0"><strong className="text-[13px] truncate block text-slate-900">{trip.destinationName}</strong>
              <span className="text-[11px] text-slate-500">{trip.distanceKm.toFixed(0)} km · {Math.floor(trip.durationMinutes/60)}h {Math.round(trip.durationMinutes%60)}min</span>
              <span className="text-[10px] text-slate-400 block">{new Date(trip.createdAt).toLocaleDateString('pt-BR')}</span></span><ChevronRight size={17} className="text-slate-400"/>
          </button>)}
        </section>
        <section className="space-y-2.5" aria-labelledby="home-suggested-trips-title">
          <div className="flex items-center justify-between gap-3"><h2 id="home-suggested-trips-title" className="text-[16px] font-extrabold tracking-tight text-slate-950">Viagens sugeridas</h2><button type="button" className="text-blue-600 text-xs font-semibold shrink-0" onClick={props.onOpenAllSuggestions}>Ver todas <ChevronRight size={14} className="inline"/></button></div>
          {suggested.length===0 && <p className="text-xs bg-slate-50 text-slate-500 rounded-2xl p-4">{gpsTouristOrigin?'Ainda não há pontos turísticos cadastrados próximos.':'Ative o GPS para descobrir pontos turísticos reais próximos.'}</p>}
          {suggested.map(place=><button type="button" key={place.id} disabled={busy} onClick={()=>void suggestDestination(place)} className="w-full p-3 border rounded-[18px] border-slate-200 bg-white shadow-[0_2px_7px_rgba(15,23,42,.035)] flex gap-3 text-left items-center min-h-[68px] disabled:opacity-50">
            <span className="w-12 h-12 bg-emerald-50 rounded-[13px] text-emerald-700 flex shrink-0 items-center justify-center"><TouristCategoryIcon kind={place.kind} name={place.name}/></span>
            <span className="flex-1 min-w-0"><strong className="text-[13px] truncate block text-slate-900">{place.name}</strong><small className="text-[11px] text-slate-500 truncate block">{place.address||'Atração turística cadastrada'}</small></span><ChevronRight size={17} className="text-slate-400"/>
          </button>)}
        </section>
        <button type="button" onClick={props.onAdvancedPlanning} className="w-full py-2 text-blue-700 underline text-xs font-semibold">Mais opções de planejamento</button>
      </div>}
    </div>
    {showConvoyActions && <ConvoyActionModal
      onClose={()=>setShowConvoyActions(false)}
      onCreate={()=>{setShowConvoyActions(false);setShowCreateConvoy(true);}}
      onJoin={()=>{setShowConvoyActions(false);props.onJoinConvoy();}}
    />}
    {showCreateConvoy && <CreateConvoyModal
      trips={props.trips} vehicle={props.currentVehicle} signedIn={props.signedIn}
      onClose={()=>setShowCreateConvoy(false)}
      onCreate={props.onCreateConvoy}
      onPlanRoute={()=>showSheet('destination')}
      onOpenProfile={props.onOpenProfile}
      onLogin={props.onLogin}
    />}
    {mapTarget?.coords && <DestinationExplorer key={destinationExploreKey(mapTarget)} target={mapTarget} vehicle={props.currentVehicle}
      gpsAvailable={Boolean(liveCoords)} getOrigin={gpsCoordinates}
      autoStartEnabled={!props.activeTripInProgress}
      getOriginLabel={()=>savedOriginName.current} onStartTrip={props.onStartTrip}
      selectedRouteId={displayRoute?.selectedId}
      onMapRoute={(origin,options,selectedId)=>setDisplayRoute({origin,options,selectedId})}
      onClose={()=>{setMapTarget(null);setDisplayRoute(null);setCollapsed(false);}} />}
    {(sheet==='km'||sheet==='hours') && !preview && <CreateTouristCircuitScreen
      mode={sheet} km={km} hours={hours} travelMode={travelMode} coords={useGps?liveCoords:origin.coords}
      originLabel={useGps?undefined:origin.name||'Escolha o ponto de partida'}
      originControls={originControls}
      onDestination={()=>showSheet('destination')}
      tripType={tripType} preference={preference} busy={busy}
      nearbySuggestions={nearbySuggestions}
      selectedNearbyIds={selectedNearbyIds}
      onToggleNearby={toggleNearby}
      onClearNearby={()=>setSelectedNearbyIds([])}
      warning={warning} validation={!useGps&&!origin.coords?'Escolha uma origem para o rolê.':validation} error={error}
      onClose={closeSheet} onModeChange={setSheet}
      onKmChange={setKm} onHoursChange={setHours} onStep={stepValue}
      onTripTypeChange={()=>setTripType(value=>value==='round_trip'?'one_way':'round_trip')}
      onPreferenceChange={setPreference}
      onTravelModeChange={setTravelMode}
      onSubmit={()=>void submitCircuit()}
    />}

    {preview && <TripPreviewScreen
      key={preview.id} trip={preview}
      vehicleType={travelMode}
      isSaved={props.trips.some(savedTrip=>savedTrip.id===preview.id)}
      error={error}
      onRegenerate={preview.id===circuitPreviewId?()=>void submitCircuit(true):undefined}
      regenerating={busy}
      onDragWaypoint={point=>void editPreviewRoute(point)}
      mapEditing={mapEditing} mapEditError={mapEditError}
      onClose={()=>setPreview(null)}
      onSave={()=>props.onSaveTrip(preview)}
      onAdjust={()=>{
        if(props.currentVehicle){props.onViewTripDetails(preview);setPreview(null);}
        else{setPreview(null);setSheet(preview.id===circuitPreviewId?lastCircuitMode:'destination');}
      }}
      onStart={()=>{props.onStartTrip(preview);setPreview(null);}}
    />}
    {sheet==='destination' && <div role="presentation" className="fixed inset-0 z-[70] bg-slate-950/10 flex items-end"
      onMouseDown={event=>{if(event.target===event.currentTarget)closeSheet();}}>
      <section role="dialog" aria-modal="true" aria-label="Escolher origem e destino"
        className="rdv-figma-preview bg-white w-full max-w-xl mx-auto flex flex-col min-h-[56dvh] max-h-[75dvh] overflow-hidden">
        <header className="flex gap-3 items-center p-4 bg-white border-b border-slate-100">
          <button type="button" aria-label="Voltar" onClick={closeSheet} className="min-w-11 min-h-11 flex items-center justify-center"><X size={20}/></button>
          <h1 className="text-[18px] font-bold">Escolher destino</h1>
        </header>
        <div className="p-5 pt-1 space-y-4 min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <h2 className="text-xl font-extrabold">Rota com origem e destino</h2>
          <div className="rdv-create-tabs rdv-route-mode-tabs" role="group" aria-label="Tipo de planejamento"><button type="button" className="is-selected" aria-pressed={true}>Destino</button><button type="button" aria-pressed={false} disabled={busy} onClick={()=>showSheet('km')}>Rolê · km</button><button type="button" aria-pressed={false} disabled={busy} onClick={()=>showSheet('hours')}>Rolê · horas</button></div>
          <fieldset className="border border-slate-200 rounded-xl p-3 space-y-2" aria-label="Preferência de rota">
            <legend className="text-sm font-bold px-1">Preferência de rota</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="destination-route-preference" checked={destinationRoutePreference==='fast'}
                onChange={()=>setDestinationRoutePreference('fast')}/> Mais rápida — prioriza tempo de viagem
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="destination-route-preference" checked={destinationRoutePreference==='tourist'}
                onChange={()=>setDestinationRoutePreference('tourist')}/> Mais turística — prioriza atrações
            </label>
          </fieldset>
          {originControls}
          <LocationSearch label="Destino" value={dest} onChange={setDest} bias={liveCoords} allowManualPin autoSuggest
            suggestions={destinationSuggestions} suggestionsTitle="Sugestões perto de você" placeholder="Cidade, endereço, parque ou restaurante"/>
          <button type="button" onClick={()=>setShowDestMap(true)}
            className="w-full min-h-11 rounded-xl border border-blue-500 px-3 py-2 text-sm font-bold text-blue-800 flex items-center justify-center gap-2">
            <MapPin size={17}/> Ver no mapa
          </button>
          {destStops.length>0 && <section aria-label="Paradas no caminho" className="space-y-2">
            <h3 className="text-sm font-bold text-slate-800">Paradas no caminho</h3>
            <p className="text-[11px] text-slate-500">A rota passa pelas paradas na ordem abaixo antes de chegar ao destino.</p>
            <ManualStopsEditor value={destStops} onChange={setDestStops} bias={liveCoords} hideAddButton autoSuggest/>
          </section>}
          <button type="button" disabled={busy||destStops.length>=12}
            onClick={()=>setDestStops(value=>[...value,{id:crypto.randomUUID(),location:{name:''},stayMinutes:0}])}
            className="w-full min-h-11 rounded-xl border border-dashed border-emerald-600 px-3 py-2 text-sm font-bold text-emerald-700 flex items-center justify-center gap-2 disabled:opacity-50">
            <Plus size={17}/> {destStops.length?'Adicionar outra parada':'Adicionar paradas'}
          </button>
          {destStops.length>0 && destinationRoutePreference==='tourist' && <p className="text-[11px] text-slate-500">Com paradas, a rota segue as paradas escolhidas por você.</p>}
          {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
        </div>
        <footer className="shrink-0 bg-white border-t border-slate-100 px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]"><button type="button" onClick={()=>void submitDestination()} disabled={busy||!dest.coords||(!useGps&&!origin.coords)}
            className="w-full p-4 bg-blue-600 text-white font-bold rounded-xl disabled:opacity-50">{busy?'Calculando...':'Ver percurso'}</button></footer>
      </section>
      {showDestMap && <PlacePreviewMap destination={dest} stops={destStops} center={liveCoords??gps.lastKnownPosition?.coords}
        userCoords={liveCoords} onClose={()=>setShowDestMap(false)}
        onPick={place=>{rememberAddress(place,dest.name);setDest(place);setError('');setShowDestMap(false);}}/>}
    </div>}

  </div>;
}
