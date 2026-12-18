import {useCallback,useEffect,useMemo,useRef,useState,type CSSProperties,type PointerEvent} from 'react';
import {routeCoordinates} from '../services/routeTarget';
import {Bookmark,ChevronRight,ChevronUp,Compass,Droplets,Flag,Landmark,LocateFixed,MapPin,Mic,Mountain,Route,Search,Star,Trees,Waves,X,Luggage} from 'lucide-react';
import type {TripPlan,Vehicle} from '../types';
import type {ExploreArea,ExploreFilter,ExplorePlace} from '../types/explore';
import type {Place} from '../types/admin';
import {fuelApi} from '../services/fuelApi';
import {EXPLORE_AREA_LABELS,exploreDistanceKm,explorePlaceToMapPlace,exploreRegionFitPoints,filterExplorePlaces,mergeExplorePlaces} from '../services/explorePlaces';
import {useDeviceLocation} from '../hooks/useDeviceLocation';
import {useTouristDiscoveryAnchor} from '../hooks/useTouristDiscoveryAnchor';
import {useNearbyPlaces} from '../hooks/useNearbyPlaces';
import {useExplorePhotos} from '../hooks/useExplorePhotos';
import {useGpsPermissionAction} from '../hooks/useGpsPermissionAction';
import {InteractiveMap} from './InteractiveMap';
import {TripPreviewScreen} from './TripPreviewScreen';
import {RouteSupportStops} from './RouteSupportStops';
import {ExplorePlacePhoto} from './ExplorePlacePhoto';
import {fetchRouteChoices,choiceToTrip} from '../services/routeChoices';
import {prepareRoadPreview} from '../services/itinerary';
import {createRoadDraft} from '../services/touristCircuit';
import type {VacationRoute} from '../types/vacationRoutes';
import {useAuth} from '../contexts/AuthContext';
import {searchLocations} from '../services/locationSearch';
import {orderStopsAlongRoute,type RouteSupportItem} from '../services/routeSupport';
import type {LocationSelection} from '../types/itinerary';
import {GUEST_NAVIGATION_VEHICLE} from '../services/guestNavigationVehicle';
import '../role-explore-figma.css';

interface ToursTabProps {
  currentVehicle:Vehicle|null;
  onStartTrip:(trip:TripPlan)=>void;
  onSaveTrip:(trip:TripPlan)=>void;
  savedTripIds:string[];
}
const PAGE_SIZE=20;
const filterTitles:Record<ExploreFilter,string>={all:'Todos os passeios',near:'Perto de você',
  nature:'Natureza',culture:'Cultura',road:'Estradas',cities:'Cidades',
  waterfalls:'Cachoeiras',lakes:'Lagos',parks:'Parques',racetracks:'Autódromos',businesses:'Estabelecimentos',
  vacation:'Para passear nas férias',day_trip:'Passeios comuns'};
function isSaoPauloArea(coords:[number,number]) {
  return coords[0]>-23.9&&coords[0]<-23.2&&coords[1]>-47.05&&coords[1]<-46.2;
}
const vacationIcons:Record<string,typeof Luggage>={luggage:Luggage,waves:Waves,mountain:Mountain,
  droplets:Droplets,landmark:Landmark,trees:Trees,route:Route};
export function ToursTab({currentVehicle,onStartTrip,onSaveTrip,savedTripIds}:ToursTabProps){
  const auth=useAuth();
  const gps=useDeviceLocation(true,'role-explore-figma');
  const permission=useGpsPermissionAction(gps.retry);
  const origin=gps.status==='ready'?gps.position?.coords:undefined;
  const [mapFocus,setMapFocus]=useState<[number,number]|null>(null);
  // Center once on a real GPS fix. Later readings must not undo manual panning.
  useEffect(()=>{if(origin)setMapFocus(current=>current??[...origin]);},[origin?.[0],origin?.[1]]);
  const [collapsed,setCollapsed]=useState(true);
  const [dragOffset,setDragOffset]=useState(0);
  const dragStart=useRef<number|null>(null),swallowClick=useRef(false);
  const finishSheetDrag=(event:PointerEvent<HTMLButtonElement>)=>{
    if(dragStart.current===null)return;
    const delta=event.clientY-dragStart.current;
    dragStart.current=null;setDragOffset(0);
    if(Math.abs(delta)<36)return;
    setCollapsed(delta>0);swallowClick.current=true;
    window.setTimeout(()=>{swallowClick.current=false;},0);
  };
  const centerOnGps=()=>{
    if(origin)setMapFocus([...origin]);
    else{setCollapsed(false);void permission.request();}
  };
  const touristOrigin=useTouristDiscoveryAnchor(origin);
  // A aba Explorar procura destinos de passeio, não apenas os 5 km do mapa de postos.
  const places=useNearbyPlaces(touristOrigin?[touristOrigin]:[],Boolean(touristOrigin),120);
  const [classified,setClassified]=useState<Place[]>([]);
  const [classifiedStatus,setClassifiedStatus]=useState<'loading'|'ready'|'unavailable'>('loading');
  useEffect(()=>{
    const controller=new AbortController();
    void fuelApi<{items:Place[]}>('/places/tourism',{signal:controller.signal}).then(result=>{
      if(!controller.signal.aborted){setClassified(result.items);setClassifiedStatus('ready');}
    }).catch(()=>{if(!controller.signal.aborted)setClassifiedStatus('unavailable');});
    return()=>controller.abort();
  },[]);
  const [filter,setFilter]=useState<ExploreFilter>('all');
  const [area,setArea]=useState<ExploreArea>('all');
  const [query,setQuery]=useState('');
  const [visibleCount,setVisibleCount]=useState(PAGE_SIZE);
  const updateQuery=(value:string)=>{setQuery(value);setVisibleCount(PAGE_SIZE);};
  const updateFilter=(value:ExploreFilter)=>{
    setFilter(value);setVisibleCount(PAGE_SIZE);
    if(value==='vacation'||value==='day_trip'){setArea('all');setCollapsed(false);}
  };
  // Each pick, even of the same region again, frames it on the map.
  const [areaFitRequest,setAreaFitRequest]=useState(0);
  const updateArea=(value:ExploreArea)=>{
    setArea(value);setVisibleCount(PAGE_SIZE);
    if(filter==='near')setFilter('all');
    setAreaFitRequest(count=>count+1);
  };
  const [vacationRoutes,setVacationRoutes]=useState<VacationRoute[]>([]);
  const [previewRoute,setPreviewRoute]=useState<VacationRoute|null>(null);
  const [ratingDraft,setRatingDraft]=useState(0);
  const [commentDraft,setCommentDraft]=useState('');
  const [busyId,setBusyId]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [preview,setPreview]=useState<TripPlan|null>(null);
  const [previewDestination,setPreviewDestination]=useState<string|null>(null);
  const [previewError,setPreviewError]=useState('');
  /** Route before any stop was added: "Pelo caminho" keeps listing the same road. */
  const [supportRoute,setSupportRoute]=useState<[number,number][]>([]);
  const [supportPins,setSupportPins]=useState<Place[]>([]);
  const [supportFocus,setSupportFocus]=useState<[number,number]|null>(null);
  const showSupportOnMap=useCallback((items:RouteSupportItem[])=>setSupportPins(items.filter(item=>item.onMap)
    .map(item=>({id:item.id,name:item.name,kind:item.kind as Place['kind'],lat:item.coords[0],lng:item.coords[1],
      address:item.address||'',sourceUrl:'',description:'',website:'',phone:item.phone||'',active:true,managed:item.verified}))),[]);
  /** Any city or address, not only registered destinations ("Belo Horizonte"). */
  const [cityResults,setCityResults]=useState<LocationSelection[]>([]);
  useEffect(()=>{
    const text=query.trim();
    setCityResults([]);
    if(text.length<3)return;
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{
      void searchLocations(text,origin,controller.signal).then(result=>{
        if(controller.signal.aborted)return;
        setCityResults(result.results.filter(place=>place.coords&&place.coords.length===2).slice(0,3));
      }).catch(()=>{/* A busca de cidades é um atalho; os passeios cadastrados continuam na lista. */});
    },450);
    return()=>{controller.abort();window.clearTimeout(timer);};
  },[query]);
  const [voiceError,setVoiceError]=useState('');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);

  const allPlaces=useMemo(()=>mergeExplorePlaces([...classified,...places],touristOrigin),
    [classified,places,touristOrigin?.[0],touristOrigin?.[1]]);
  const filtered=useMemo(()=>filterExplorePlaces(allPlaces,filter,query,touristOrigin,area),
    [allPlaces,filter,query,touristOrigin?.[0],touristOrigin?.[1],area]);
  // Map pins for the listed passeios: the map only loads its own places from
  // zoom 9, so a whole region would otherwise appear empty.
  const pinnedPlaces=useMemo(()=>filtered.map(explorePlaceToMapPlace),[filtered]);
  const fitArea=useMemo(()=>areaFitRequest?{key:areaFitRequest,points:exploreRegionFitPoints(filtered,area)}:null,
    // Only a new pick moves the camera; places loading later keep the frame.
    [areaFitRequest]);// eslint-disable-line react-hooks/exhaustive-deps
  const visible=filtered.slice(0,visibleCount);
  const photos=useExplorePhotos(visible,!collapsed);
  const featured=filtered[0];
  const regionLabel=touristOrigin&&isSaoPauloArea(touristOrigin)?'São Paulo, SP':touristOrigin?'Localização atual':'';
  const nearest=touristOrigin&&featured?Math.round(exploreDistanceKm(touristOrigin,featured.coords)):null;

  const loadRoute=async(place:Pick<ExplorePlace,'id'|'name'|'coords'|'tourismPurpose'|'routeCoords'>,saveOnly=false,startNow=false)=>{
    if(!origin){
      setError('Ative o GPS para calcular uma rota real a partir da sua localização.');
      setCollapsed(false);
      await permission.request();return;
    }
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;
    setBusyId(place.id);setError('');
    try{
      const vacation=place.tourismPurpose==='vacation';
      const options=await fetchRouteChoices(origin,routeCoordinates(place)!,controller.signal,vacation?'fast':'tourist');
      if(controller.signal.aborted)return;
      if(!options.length)throw new Error('Nenhuma rota rodoviária encontrada para este destino.');
      const verified={...choiceToTrip(options[0],currentVehicle||GUEST_NAVIGATION_VEHICLE,origin,{
        name:place.name,coords:routeCoordinates(place)!
      }), tourismPurpose:place.tourismPurpose};
      if(saveOnly)onSaveTrip(verified);
      else if(startNow&&!vacation)onStartTrip(verified);
      else{
        setPreviewDestination(vacation?place.id:null);
        setSupportRoute(vacation?verified.routePath:[]);setSupportPins([]);setSupportFocus(null);
        setPreviewError('');
        setPreview(verified);
      }
    }catch(err){
      if(!controller.signal.aborted){setError((err as Error).message);setCollapsed(false);}
    }finally{
      if(pending.current===controller){pending.current=null;setBusyId(null);}
    }
  };
  // Rotas prontas de férias cadastradas no admin.
  useEffect(()=>{
    if(filter!=='vacation')return;
    const controller=new AbortController();
    void fuelApi<{items:VacationRoute[]}>('/vacation-routes',{signal:controller.signal})
      .then(result=>{if(!controller.signal.aborted)setVacationRoutes(result.items);})
      .catch(()=>{/* A lista de destinos continua disponível sem as rotas prontas. */});
    return()=>controller.abort();
  },[filter,auth.user?.id]);
  const loadVacationRoute=async(route:VacationRoute)=>{
    if(!origin){
      setError('Ative o GPS para calcular uma rota real a partir da sua localização.');
      setCollapsed(false);
      await permission.request();return;
    }
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;
    setBusyId(route.id);setError('');
    try{
      const last=route.stops[route.stops.length-1];
      const draft=createRoadDraft({originName:'Sua localização atual',originCoords:origin,
        destinationName:last.name,destinationCoords:[last.lat,last.lng],
        vehicle:currentVehicle||GUEST_NAVIGATION_VEHICLE,circular:false,limits:{mode:'destination'}});
      draft.title=route.title;
      draft.manualStops=route.stops.slice(0,-1).map(stop=>({id:crypto.randomUUID(),
        stayMinutes:stop.stayMinutes,
        location:{id:stop.placeId??stop.id,name:stop.name,address:stop.address,coords:[stop.lat,stop.lng] as [number,number]}}));
      const verified=await prepareRoadPreview(draft,currentVehicle||GUEST_NAVIGATION_VEHICLE,controller.signal);
      if(controller.signal.aborted)return;
      verified.title=route.title;
      verified.tourismPurpose='vacation';
      setPreviewDestination(route.id);
      setSupportRoute(verified.routePath);setSupportPins([]);setSupportFocus(null);
      setPreviewRoute(route);setRatingDraft(route.myRating??0);setCommentDraft(route.myComment??'');
      setPreviewError('');
      setPreview(verified);
    }catch(err){
      if(!controller.signal.aborted){setError((err as Error).message);setCollapsed(false);}
    }finally{
      if(pending.current===controller){pending.current=null;setBusyId(null);}
    }
  };
  const submitRating=async()=>{
    if(!previewRoute||!ratingDraft)return;
    setBusyId(`rating:${previewRoute.id}`);setPreviewError('');
    try{
      const updated=await fuelApi<VacationRoute>(`/vacation-routes/${encodeURIComponent(previewRoute.id)}/rating`,
        {method:'POST',body:JSON.stringify({rating:ratingDraft,comment:commentDraft})});
      setPreviewRoute(updated);
      setVacationRoutes(routes=>routes.map(route=>route.id===updated.id?updated:route));
    }catch(err){setPreviewError((err as Error).message);}
    finally{setBusyId(null);}
  };
  const closePreview=()=>{
    pending.current?.abort();
    setPreview(null);setPreviewDestination(null);setPreviewRoute(null);setPreviewError('');setSupportRoute([]);setSupportPins([]);setSupportFocus(null);
  };
  const toggleStop=async(place:{id:string;name:string;coords:[number,number];kind:string})=>{
    if(!preview||pending.current)return;
    const controller=new AbortController();
    pending.current=controller;
    setBusyId(place.id);setPreviewError('');
    const stops=preview.manualStops??[];
    // A new stop goes where it sits along the road, not always last.
    const nextStops=stops.some(stop=>stop.location.id===place.id)
      ? stops.filter(stop=>stop.location.id!==place.id)
      : orderStopsAlongRoute(supportRoute.length>1?supportRoute:preview.routePath,
        [...stops,{id:crypto.randomUUID(),stayMinutes:0,location:{id:place.id,name:place.name,
          coords:place.coords,category:place.kind}}],stop=>stop.location.coords);
    try{
      const next=await prepareRoadPreview({...preview,manualStops:nextStops},currentVehicle||GUEST_NAVIGATION_VEHICLE,controller.signal);
      if(!controller.signal.aborted)setPreview(next);
    }catch(error){if(!controller.signal.aborted)setPreviewError((error as Error).message);}
    finally{if(pending.current===controller){pending.current=null;setBusyId(null);}}
  };
  const speechSearch=()=>{
    setVoiceError('');
    type Rec={lang:string;onresult:((ev:{results:{[i:number]:{[j:number]:{transcript:string}}}})=>void)|null;onerror:(()=>void)|null;start:()=>void};
    const target=window as Window&{SpeechRecognition?:new()=>Rec;webkitSpeechRecognition?:new()=>Rec};
    const Recognizer=target.SpeechRecognition||target.webkitSpeechRecognition;
    if(!Recognizer){setVoiceError('Busca por voz indisponível neste dispositivo.');return;}
    const recognition=new Recognizer();
    recognition.lang='pt-BR';
    recognition.onresult=event=>updateQuery(event.results[0][0].transcript);
    recognition.onerror=()=>setVoiceError('Não foi possível ouvir a busca. Digite o destino.');
    recognition.start();
  };

  return <section className="rdv-explore-page" aria-label="Explorar passeios"
    data-sheet-collapsed={collapsed} data-sheet-dragging={dragOffset!==0}
    style={{'--rdv-explore-drag-y':`${dragOffset}px`} as CSSProperties}>
    <header className="rdv-explore-header">
      <div className="rdv-explore-heading">
        <h1>Explorar</h1>
        <select aria-label="Região dos passeios" value={area}
          onChange={event=>updateArea(event.target.value as ExploreArea)}>
          {Object.entries(EXPLORE_AREA_LABELS).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="rdv-explore-search">
        <Search size={20} strokeWidth={1.5} aria-hidden="true"/>
        <input type="search" aria-label="Buscar passeios" placeholder="Buscar passeios"
          onFocus={()=>setCollapsed(false)}
          value={query} onChange={event=>updateQuery(event.target.value)}/>
        {query?<button type="button" aria-label="Limpar busca" onClick={()=>updateQuery('')}><X size={19}/></button>:
          <button type="button" aria-label="Buscar por voz" onClick={speechSearch}><Mic size={19} strokeWidth={1.3}/></button>}
      </div>
      <div role="group" aria-label="Filtrar passeios" className="rdv-explore-filters">
        <button type="button" aria-pressed={filter==='all'}
          onClick={()=>updateFilter('all')} className={filter==='all'?'is-selected':''}>
          <Compass size={17} strokeWidth={1.6}/>Todos
        </button>
        <button type="button" aria-pressed={filter==='vacation'}
          onClick={()=>updateFilter('vacation')} className={filter==='vacation'?'is-selected':''}>
          <Luggage size={17} strokeWidth={1.6}/>{filterTitles.vacation}
        </button>
        <button type="button" aria-pressed={filter==='near'}
          onClick={()=>updateFilter('near')} className={filter==='near'?'is-selected':''}>
          <LocateFixed size={17} strokeWidth={1.7}/>Perto de mim
        </button>
        <button type="button" aria-pressed={filter==='day_trip'}
          onClick={()=>updateFilter('day_trip')} className={filter==='day_trip'?'is-selected':''}>Passeio comum</button>
        <button type="button" aria-pressed={filter==='nature'}
          onClick={()=>updateFilter('nature')} className={filter==='nature'?'is-selected':''}>
          <Trees size={17} strokeWidth={1.6}/>Natureza
        </button>
        <button type="button" aria-pressed={filter==='businesses'}
          onClick={()=>updateFilter('businesses')} className={filter==='businesses'?'is-selected':''}>Estabelecimentos</button>
        <button type="button" aria-pressed={filter==='road'}
          onClick={()=>updateFilter('road')} className={filter==='road'?'is-selected':''}>Estrada</button>
        <button type="button" aria-pressed={filter==='racetracks'}
          onClick={()=>updateFilter('racetracks')} className={filter==='racetracks'?'is-selected':''}>
          <Flag size={17} strokeWidth={1.6}/>Autódromos
        </button>
        <button type="button" aria-pressed={filter==='waterfalls'}
          onClick={()=>updateFilter('waterfalls')} className={filter==='waterfalls'?'is-selected':''}>
          <Droplets size={17} strokeWidth={1.6}/>Cachoeiras
        </button>
        <button type="button" aria-pressed={filter==='lakes'}
          onClick={()=>updateFilter('lakes')} className={filter==='lakes'?'is-selected':''}>
          <Waves size={17} strokeWidth={1.6}/>Lagos
        </button>
        <button type="button" aria-pressed={filter==='parks'}
          onClick={()=>updateFilter('parks')} className={filter==='parks'?'is-selected':''}>
          <Trees size={17} strokeWidth={1.6}/>Parques
        </button>
        <button type="button" aria-pressed={filter==='culture'}
          onClick={()=>updateFilter('culture')} className={filter==='culture'?'is-selected':''}>
          <Landmark size={17} strokeWidth={1.6}/>Cultura
        </button>
        <button type="button" aria-pressed={filter==='cities'}
          onClick={()=>updateFilter('cities')} className={filter==='cities'?'is-selected':''}>
          <MapPin size={17} strokeWidth={1.6}/>Cidades
        </button>
      </div>
      {voiceError&&<p role="status" className="rdv-explore-search-note">{voiceError}</p>}
    </header>
    <div className="rdv-explore-map" aria-label="Mapa das redondezas">
      <InteractiveMap roadStyle initialStyle="light" userLiveCoords={origin}
        focusedCoords={mapFocus} focusedZoom={12.5} placeDensityMode="all"
        fitArea={fitArea} pinnedPlaces={pinnedPlaces}
        onGoToPlace={place=>void loadRoute(allPlaces.find(item=>item.id===place.id)??place,false,true)}
        showFuelStations={false} hidePolicePlaces className="w-full h-full"/>
      <button type="button" className="rdv-explore-map-gps" aria-label="Centralizar nas redondezas do GPS"
        onClick={centerOnGps}><LocateFixed size={22}/></button>
      {nearest!==null&&<span className="rdv-explore-distance-badge"
        title="Distância aproximada em linha reta (não é um percurso calculado)">
        <Route size={16}/>{nearest} km
      </span>}
    </div>
    <div className="rdv-explore-sheet">
      <button type="button" className="rdv-explore-sheet-toggle"
        aria-label={collapsed?'Mostrar lista de passeios':'Recolher lista de passeios'}
        aria-expanded={!collapsed} aria-controls="rdv-explore-results"
        onPointerDown={event=>{
          if(!event.isPrimary||event.button!==0)return;
          dragStart.current=event.clientY;swallowClick.current=false;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event=>{if(dragStart.current!==null)setDragOffset(Math.max(-500,Math.min(500,event.clientY-dragStart.current)));}}
        onPointerUp={finishSheetDrag}
        onPointerCancel={()=>{dragStart.current=null;setDragOffset(0);}}
        onLostPointerCapture={()=>{dragStart.current=null;setDragOffset(0);}}
        onClick={()=>{if(!swallowClick.current)setCollapsed(value=>!value);}}>
        <span className="rdv-explore-sheet-handle" aria-hidden="true"/>
        <ChevronUp size={19} aria-hidden="true" className={collapsed?'':'is-expanded'}/>
      </button>
      <div className="rdv-explore-sheet-title">
        <h2>{query.trim()?'Resultados':filter==='near'&&!origin?'Passeios':filterTitles[filter]}</h2>
        <span>{filtered.length} locais · {filter==='near'?regionLabel:EXPLORE_AREA_LABELS[area]}</span>
      </div>
      <div id="rdv-explore-results" className="rdv-explore-sheet-body" hidden={collapsed}>
      {error&&<p role="alert" className="rdv-explore-alert">{error}</p>}
      {gps.status!=='ready'&&<div className="rdv-explore-gps-hint">
        <button type="button" onClick={()=>void permission.request()}>Ativar GPS</button>
      </div>}
      <div className="rdv-explore-list" aria-label="Passeios encontrados">
        {/* Rotas e cidades ficam dentro da área que rola: fora dela, as 10 rotas
            prontas de férias ocupavam o painel todo e nada rolava no celular. */}
        {cityResults.length>0&&<div className="rdv-explore-city-trips" role="group" aria-label="Viajar para uma cidade">
          <p className="rdv-explore-city-title">Viajar para</p>
          {cityResults.map(city=>{
            const id=`city:${city.id??`${city.coords![0].toFixed(4)},${city.coords![1].toFixed(4)}`}`;
            return <button key={id} type="button" disabled={busyId!==null}
              aria-label={`Planejar viagem de férias para ${city.name}`}
              onClick={()=>void loadRoute({id,name:city.name,coords:city.coords!,tourismPurpose:'vacation'})}
              className="rdv-explore-city-trip">
              <Luggage size={17} strokeWidth={1.6} aria-hidden="true"/>
              <span><strong>{city.name}</strong>{city.address&&city.address!==city.name&&<small>{city.address}</small>}</span>
              {busyId===id?<span className="rdv-explore-city-busy">Calculando…</span>:<ChevronRight size={16} aria-hidden="true"/>}
            </button>;
          })}
        </div>}
        {filter==='vacation'&&vacationRoutes.length>0&&<div className="rdv-explore-city-trips" role="group" aria-label="Rotas prontas para passear nas férias">
          <p className="rdv-explore-city-title">Rotas prontas de férias</p>
          {vacationRoutes.map(route=>{
            const Icon=vacationIcons[route.icon]??Luggage;
            return <button key={route.id} type="button" disabled={busyId!==null}
              aria-label={`Abrir rota de férias ${route.title}`}
              onClick={()=>void loadVacationRoute(route)} className="rdv-explore-city-trip">
              <Icon size={17} strokeWidth={1.6} aria-hidden="true"/>
              <span><strong>{route.title}{route.state?` · ${route.state}`:''}</strong>
                <small>{route.stops.map(stop=>stop.name).join(' → ')}</small>
                {route.description&&<small>{route.description}</small>}
                <small>{route.ratingCount
                  ? `★ ${route.ratingAverage?.toFixed(1)} · ${route.ratingCount} avaliação(ões)`
                  : 'Sem avaliações ainda'}</small></span>
              {busyId===route.id?<span className="rdv-explore-city-busy">Calculando…</span>:<ChevronRight size={16} aria-hidden="true"/>}
            </button>;
          })}
        </div>}
        {visible.map(source=>{
          const place={...source,...(photos[source.id]||{})};
          const distance=touristOrigin?exploreDistanceKm(touristOrigin,place.coords):null;
          const preparing=busyId===place.id;
          return <article key={place.id} className="rdv-explore-route-row">
            <button type="button" className="rdv-explore-photo-action"
              aria-label={`Calcular percurso para ${place.name} pela foto`}
              disabled={busyId!==null} onClick={()=>void loadRoute(place,false,true)}>
              <ExplorePlacePhoto place={place}/>
            </button>
            <div className="rdv-explore-route-copy">
              <span className="rdv-explore-route-category">{place.category}</span>
              {place.photoPage && place.photoCredit && <a href={place.photoPage}
                target="_blank" rel="noopener noreferrer"
                className="rdv-explore-photo-credit"
                title={`Fotografia: ${place.photoCredit}`}>
                Foto: {place.photoCredit}
              </a>}
              <h3><button type="button" className="rdv-explore-title-action"
                title={`Calcular percurso para ${place.name}`}
                disabled={busyId!==null} onClick={()=>void loadRoute(place,false,true)}>{place.name}</button></h3>
              <p>{place.city||place.address}{distance!==null?` · a ${Math.round(distance)} km`:''}</p>
              <button type="button" aria-label={`Ver rota para ${place.name}`}
                disabled={busyId!==null} onClick={()=>void loadRoute(place)}
                className="rdv-explore-route-cta">
                <Route size={14} strokeWidth={1.7}/>
                {preparing?'Calculando rota…':'Ver percurso'}
                <ChevronRight size={15} className="rdv-explore-chevron"/>
              </button>
            </div>
            <button type="button" aria-label={`Salvar rota para ${place.name}`}
              title="Calcular percurso e salvar nas minhas viagens" disabled={busyId!==null}
              onClick={()=>void loadRoute(place,true)} className="rdv-explore-bookmark">
              <Bookmark size={19} strokeWidth={1.5}/>
            </button>
          </article>;
        })}
        {visible.length<filtered.length&&<button type="button" className="rdv-explore-more"
          onClick={()=>setVisibleCount(count=>count+PAGE_SIZE)}>Mostrar mais</button>}
        {filtered.length===0&&cityResults.length===0&&<div className="rdv-explore-empty">
          <Compass size={24} strokeWidth={1.5}/>
          <strong>{(filter==='vacation'||filter==='day_trip')&&classifiedStatus!=='ready'
            ? classifiedStatus==='loading'?'Carregando destinos…':'Não foi possível carregar os destinos.'
            : query||filter==='vacation'||filter==='day_trip'?'Nenhum passeio encontrado':'Nenhum passeio próximo cadastrado'}</strong>
          {query&&<button type="button" onClick={()=>{updateQuery('');updateFilter('all');}}>Limpar busca</button>}
        </div>}
      </div>
      </div>
    </div>
    {preview&&<TripPreviewScreen key={preview.id} trip={preview}
      vehicleType={currentVehicle?.type||'motorcycle'} isSaved={savedTripIds.includes(preview.id)}
      onClose={closePreview} onAdjust={closePreview}
      mapEditing={busyId!==null} mapEditError={previewError}
      highlightPlaces={previewDestination?supportPins:undefined} focusedCoords={supportFocus}
      routeDetails={<>
        {previewRoute&&<section aria-label={`Avaliar a rota ${previewRoute.title}`}
          style={{display:'flex',flexDirection:'column',gap:8,padding:'12px 4px'}}>
          <strong>{previewRoute.title}</strong>
          <span style={{fontSize:13,color:'#64748b'}}>{previewRoute.stops.map(stop=>stop.name).join(' → ')}</span>
          <span style={{fontSize:13}}>{previewRoute.ratingCount
            ? `★ ${previewRoute.ratingAverage?.toFixed(1)} · ${previewRoute.ratingCount} avaliação(ões)`
            : 'Sem avaliações ainda — seja a primeira pessoa a avaliar.'}</span>
          {auth.user?<>
            <div role="group" aria-label="Sua avaliação em estrelas" style={{display:'flex',gap:4}}>
              {[1,2,3,4,5].map(star=><button key={star} type="button"
                aria-label={`${star} estrela${star>1?'s':''}`} aria-pressed={ratingDraft===star}
                onClick={()=>setRatingDraft(star)}
                style={{color:star<=ratingDraft?'#f59e0b':'#cbd5e1',background:'none',border:'none',cursor:'pointer',padding:2}}>
                <Star size={24} fill={star<=ratingDraft?'currentColor':'none'}/></button>)}
            </div>
            <textarea aria-label="Comentário da avaliação" value={commentDraft} maxLength={500} rows={2}
              placeholder="Comentário opcional sobre essa rota"
              onChange={event=>setCommentDraft(event.target.value)}
              style={{border:'1px solid #cbd5e1',borderRadius:12,padding:'8px 10px',fontSize:14}}/>
            <button type="button" disabled={!ratingDraft||busyId!==null} onClick={()=>void submitRating()}
              style={{alignSelf:'flex-start',border:'1px solid #265de9',color:'#265de9',background:'#f5f8ff',
                borderRadius:12,padding:'8px 14px',fontWeight:700,fontSize:13}}>
              {previewRoute.myRating?'Atualizar avaliação':'Enviar avaliação'}</button>
          </>:<button type="button" onClick={auth.promptLogin}
            style={{alignSelf:'flex-start',border:'1px solid #265de9',color:'#265de9',background:'#f5f8ff',
              borderRadius:12,padding:'8px 14px',fontWeight:700,fontSize:13}}>
            Entrar para avaliar</button>}
        </section>}
        {previewDestination&&supportRoute.length>1&&<RouteSupportStops key={previewDestination}
        routePath={supportRoute} stops={preview.manualStops??[]} busy={busyId!==null}
        onToggle={item=>void toggleStop(item)} onShowOnMap={showSupportOnMap}
        onFocus={item=>setSupportFocus([...item.coords])}/>}</>}
      onSave={()=>onSaveTrip(preview)}
      onStart={()=>{onStartTrip(preview);closePreview();}}/>}
  </section>;
}
