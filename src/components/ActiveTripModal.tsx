import { RouteConditionsStatus,type ConditionsStatus } from './RouteConditionsStatus';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CameraMode } from '../services/mapCameraController';
import confetti from 'canvas-confetti';
import { TripPlan, Vehicle, Achievement, ConvoyParticipant, MeetingPoint } from '../types';
import { InteractiveMap } from './InteractiveMap';
import { Speedometer } from './Speedometer';
import { VoiceGuidanceControl } from './VoiceGuidanceControl';
import { RouteOfflineMapControl } from './RouteOfflineMapControl';
import { routeMapSignature } from '../services/routeMapTiles';
import { isNativeApp } from '../services/nativeApp';
import '../role-navigation-figma.css';
import {useMapAppearance} from '../hooks/useMapAppearance';
import { nextNavigationGuidance } from '../services/navigationGuidance';
import { useViewportRoadClosures } from '../hooks/useViewportRoadClosures';
import { findBlockingRoadClosure } from '../services/roadClosures';
import { splitRouteAtPosition } from '../services/routeProgress';
import { useAutoReroute } from '../hooks/useAutoReroute';
import { isGpsOutsideRouteCorridor,eligibleAutomaticReroute,canAutoReroute,remainingRerouteStops,routeNeedsRefreshAfterStop,canEditStopsWhileStationary,canConfirmStopManually,requestAutomaticReroute,type ReroutedNavigation } from '../services/autoReroute';
import { RoadAlertReporter } from './RoadAlertReporter';
import { ConvoyAlertButton } from './ConvoyAlertButton';
import { activeConvoyAlert } from '../services/convoyAlerts';
import { useRoadAlerts } from '../hooks/useRoadAlerts';
import { upcomingRoadAlert } from '../services/roadAlertDistance';
import { UpcomingRoadAlertBanner } from './UpcomingRoadAlertBanner';
import type { PoliceRoute } from '../types/policeRoute';
import type { useTripTracking } from '../hooks/useTripTracking';
import { 
  Navigation, PowerOff, ArrowUp, CornerUpLeft, CornerUpRight, RotateCcw,
  MapPin, 
  AlertOctagon, 
  Home, 
  Sun, 
  CheckCircle, 
  Radio, 
  Compass,
  LocateFixed,
  ChevronDown,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Award,
  X
} from 'lucide-react';

interface ActiveTripModalProps {
  convoyParticipants?:ConvoyParticipant[];meetingPoints?:MeetingPoint[];
  /** Comboio ativo durante a navegação: habilita o botão de alerta pessoal. */
  convoyId?:string;convoyViewerId?:string;
  trip: TripPlan;
  vehicle: Vehicle;
  tracking: ReturnType<typeof useTripTracking>;
  conditions: ConditionsStatus;
  isOpen: boolean;
  onClose: () => void;
  onEndTrip: () => void;
  onCompleteTrip: (tripId: string, actualKm: number, verifiedGps: boolean) => { newAchievements: Achievement[]; leveledUp: boolean };
  onOpenSos: () => void;
  policeRoute?: PoliceRoute;
  onRemovePoliceRoute?: () => void;
  onOpenShareModal: (trip:TripPlan) => void;
  onReturnHome: () => void;
  onNavigationReroute: (next:ReroutedNavigation)=>void;
  onStopVisited: (id:string)=>void;
  onManualStopComplete: (id:string)=>boolean;
  onSkipStop: (id:string,next:ReroutedNavigation,expectedVersion:string)=>boolean;
}

// One shared empty list: `x||[]` inside render hands the map a new array on
// every GPS fix, which the map would read as changed tolls/weather.
const NO_MAP_ITEMS:never[]=[];

export const ActiveTripModal: React.FC<ActiveTripModalProps> = ({
  trip,
  convoyParticipants, meetingPoints, convoyId, convoyViewerId,
  vehicle,
  tracking,
  conditions,
  isOpen,
  onClose,
  onEndTrip,
  onCompleteTrip,
  onOpenSos,
  policeRoute,
  onRemovePoliceRoute,
  onOpenShareModal,
  onReturnHome,
  onNavigationReroute,
  onStopVisited,
  onManualStopComplete,
  onSkipStop
}) => {
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  const [showCompletionDialog, setShowCompletionDialog] = useState(false);
  const [showHomeConfirm, setShowHomeConfirm] = useState(false);
  const [dismissedGpsStop,setDismissedGpsStop]=useState(false);
  const [showRouteDetails,setShowRouteDetails] = useState(false);
  const [offlineChipHidden,setOfflineChipHidden]=useState(false);
  const [stopDecision,setStopDecision]=useState<'complete'|'skip'|null>(null);
  const [stopBusy,setStopBusy]=useState(false);
  const [stopError,setStopError]=useState<string|null>(null);
  const [stopNotice,setStopNotice]=useState<string|null>(null);
  const stopController=useRef<AbortController|null>(null);
  useEffect(()=>{
    return ()=>{
      stopController.current?.abort();
      stopController.current=null;
    };
  },[isOpen,trip.id]);
  useEffect(()=>{if(!tracking.gpsStoppedByUser)setDismissedGpsStop(false);},[tracking.gpsStoppedByUser,trip.id]);
  const showGpsStopDialog=isOpen&&tracking.gpsStoppedByUser&&!dismissedGpsStop;
  const {theme:appearanceTheme}=useMapAppearance();
  const [centerRequest,setCenterRequest] = useState(0);
  const [cameraMode,setCameraMode]=useState<CameraMode>('following');
  useEffect(()=>{if(!isOpen)setCameraMode('following');},[isOpen,trip.id]);
  const [unlockedCelebration, setUnlockedCelebration] = useState<Achievement[] | null>(null);
  const rerouted=trip.navigationReroute;
  const navigationPath=rerouted?.routePath||trip.routePath;
  const navigationSteps=rerouted?.routeSteps||trip.routeSteps;
  // Saving the map needs the app's own User-Agent (OpenFreeMap terms), which
  // only the Android app sends; the web version has no offline mode anyway.
  const offlineMapAvailable=useMemo(()=>{try{return isNativeApp();}catch{return false;}},[]);
  const routeMapId=useMemo(()=>`${trip.id}:${routeMapSignature(navigationPath)}`,[trip.id,navigationPath]);
  useEffect(()=>{
    // The hint shows when navigation opens and leaves on its own.
    setOfflineChipHidden(false);
    const timer=setTimeout(()=>setOfflineChipHidden(true),20000);
    return ()=>clearTimeout(timer);
  },[isOpen,trip.id]);
  const usingLocalRoadGraph=rerouted?.source==='offline-graph'||(!rerouted&&trip.routingSource==='offline-graph');
  const distanceTraveledKm=tracking.distanceKm;
  const routeTravelledKm=rerouted?Math.max(0,distanceTraveledKm-rerouted.trackedAtKm):distanceTraveledKm;
  const routeDistanceKm=rerouted?.distanceKm||trip.distanceKm;
  const outstandingStops=useMemo(()=>trip.stops.filter(
    stop=>!trip.navigationVisitedStopIds?.includes(stop.id)&&
      !trip.navigationSkippedStopIds?.includes(stop.id)
  ),[trip.stops,trip.navigationVisitedStopIds,trip.navigationSkippedStopIds]);
  const pendingStopMinutes=outstandingStops.reduce((sum,stop)=>
    sum+Math.max(0,stop.recommendedMinutes||0),0);
  const plannedStopMinutes=trip.stops.reduce((sum,stop)=>
    sum+Math.max(0,stop.recommendedMinutes||0),0);
  const drivingMinutes=rerouted?.drivingMinutes||trip.drivingMinutes||
    Math.max(0,trip.durationMinutes-plannedStopMinutes);
  const remainingKm=Math.max(0,routeDistanceKm-routeTravelledKm);
  const remainingMinutes=Math.max(0,Math.round(
    remainingKm/Math.max(routeDistanceKm,0.001)*drivingMinutes+pendingStopMinutes));
  const roadAlerts = useRoadAlerts(navigationPath);
  // Each of these scans the whole road path (tens of thousands of vertices on a
  // long trip). They only depend on the GPS fix and the route, so they must not
  // rerun when the render comes from the camera mode, a dialog or a timer.
  const gpsFix=tracking.status==='ready'?tracking.position:null;
  const fixLat=gpsFix?.coords[0],fixLng=gpsFix?.coords[1];
  const closurePosition = gpsFix?.coords || tracking.lastKnownPosition?.coords;
  // Check the road around the driver even when the map is panned elsewhere.
  const navigationClosures = useViewportRoadClosures(isOpen && closurePosition ? {
    south: closurePosition[0] - 0.02, north: closurePosition[0] + 0.02,
    west: closurePosition[1] - 0.02, east: closurePosition[1] + 0.02
  } : null);
  const blockedByClosure = useMemo(() => {
    if (!isOpen || !navigationClosures.length) return false;
    const remaining = splitRouteAtPosition(navigationPath, closurePosition, routeTravelledKm, routeDistanceKm).remaining;
    return Boolean(findBlockingRoadClosure(remaining, navigationClosures));
  }, [isOpen, navigationClosures, navigationPath, closurePosition, routeTravelledKm, routeDistanceKm]);
  const rerouteNotice=useAutoReroute({trip,
    position:isOpen?gpsFix:null, trackedDistanceKm:distanceTraveledKm,
    blockedByClosure, roadClosures: navigationClosures,
    enabled:isOpen,onReroute:onNavigationReroute,onStopVisited});
  const outsideCorridor=useMemo(
    ()=>isOpen&&!!gpsFix&&isGpsOutsideRouteCorridor(gpsFix,navigationPath),
    [isOpen,gpsFix,navigationPath]);
  const refreshingStopRoute=useMemo(()=>routeNeedsRefreshAfterStop(trip),[trip]);
  // The last verified line remains on screen while a newly attended stop
  // changes the itinerary. Never voice turns based on its old waypoint list.
  const recalculating=rerouteNotice==='recalculating';
  const nextTurn=useMemo(()=>(!isOpen||outsideCorridor||recalculating||refreshingStopRoute||usingLocalRoadGraph||blockedByClosure)?null:
    nextNavigationGuidance(navigationPath,navigationSteps,
      fixLat!==undefined&&fixLng!==undefined?[fixLat,fixLng]:undefined,routeTravelledKm,routeDistanceKm),
    [isOpen,outsideCorridor,recalculating,refreshingStopRoute,usingLocalRoadGraph,blockedByClosure,navigationPath,navigationSteps,
      fixLat,fixLng,routeTravelledKm,routeDistanceKm]);
  const shownRoadAlertId=useRef<string|null>(null);
  const gpsSpeedKmH=tracking.speedKmH;
  const upcoming=useMemo(()=>isOpen&&fixLat!==undefined&&fixLng!==undefined
    ?upcomingRoadAlert(roadAlerts.alerts,navigationPath,[fixLat,fixLng],routeTravelledKm,routeDistanceKm,Date.now(),
      {speedKmH:gpsSpeedKmH,shownAlertId:shownRoadAlertId.current}):null,
    [isOpen,roadAlerts.alerts,navigationPath,fixLat,fixLng,routeTravelledKm,routeDistanceKm,gpsSpeedKmH]);
  shownRoadAlertId.current=upcoming?.alert.id??null;

  if (!isOpen) return null;

  const currentSpeed = tracking.speedKmH;
  const isGpsActive = tracking.status === 'ready';
  const completionGpsVerified = distanceTraveledKm > 0;
  const actualKm = distanceTraveledKm;
  const canFinish = Number.isFinite(actualKm) && actualKm > 0;
  const nextStop = outstandingStops[0];
  const canEditStopped=canEditStopsWhileStationary(isGpsActive?tracking.position:null);
  const pendingVerified=remainingRerouteStops(trip);
  const nextVerified=pendingVerified?.[0];
  const canManageNext=!!nextStop&&nextVerified?.id===nextStop.id&&
    eligibleAutomaticReroute(trip);
  const canMarkNext=canManageNext&&!!nextStop&&canConfirmStopManually(trip,nextStop.id,
    isGpsActive?tracking.position:null);
  const canSkipNext=canManageNext&&canEditStopped;
  const cancelStopDecision=()=>{
    stopController.current?.abort();
    stopController.current=null;
    setStopBusy(false);
    setStopDecision(null);
    setStopError(null);
  };
  const confirmStopDecision=async()=>{
    if(!stopDecision||!nextStop)return;
    const targetId=nextStop.id;
    setStopError(null);
    if(stopDecision==='complete'){
      if(!canMarkNext||!onManualStopComplete(targetId)){
        setStopError('Aproxime-se da parada com GPS preciso e veículo parado.');
        return;
      }
      setStopNotice('Parada concluída manualmente. O restante do roteiro foi preservado.');
      setStopDecision(null);
      return;
    }
    if(!canSkipNext||!tracking.position||stopController.current)return;
    const controller=new AbortController();
    stopController.current=controller;
    setStopBusy(true);
    const routeVersion=trip.navigationReroute?.updatedAt||'original';
    try{
      const proposal={...trip,navigationSkippedStopIds:[
        ...(trip.navigationSkippedStopIds||[]),targetId]};
      const next=await requestAutomaticReroute(proposal,tracking.position.coords,
        tracking.distanceKm,controller.signal);
      if(controller.signal.aborted)return;
      if(!onSkipStop(targetId,next,routeVersion)){
        setStopError('A viagem mudou durante o cálculo. Confira a parada e tente novamente.');
        return;
      }
      setStopDecision(null);
      setStopNotice('Parada ignorada. O novo trajeto foi confirmado com as demais paradas.');
    }catch(error){
      if(!controller.signal.aborted){
        setStopError('Não foi possível confirmar uma nova rota. A parada e o trajeto anterior foram mantidos.');
        void error;
      }
    }finally{
      if(stopController.current===controller)stopController.current=null;
      if(!controller.signal.aborted)setStopBusy(false);
    }
  };

  const handleFinish = () => {
    if (!canFinish) return;
    const res = onCompleteTrip(trip.id, Number(actualKm.toFixed(3)), completionGpsVerified);
    if (res.newAchievements.length > 0 || res.leveledUp) {
      setUnlockedCelebration(res.newAchievements);
      confetti({
        particleCount: 100,
        spread: 70,
        origin: { y: 0.6 }
      });
    } else {
      setShowCompletionDialog(false);
      onClose();
    }
  };

  const ownConvoyMember=convoyViewerId?convoyParticipants?.find(p=>p.id===convoyViewerId):undefined;
  return (
    <div className="rdv-nav-figma-root" data-role-theme={appearanceTheme}
      data-upcoming-alert={Boolean(upcoming)} data-police-route={Boolean(policeRoute)} aria-label="Navegação GPS ativa">
      {/* O mapa continua vivo e ocupando a tela toda; a UI não intercepta os gestos. */}
      <div className="rdv-nav-figma-map rdv-flat-map">
        <InteractiveMap convoyParticipants={convoyParticipants} meetingPoints={meetingPoints}
          originCoords={rerouted?.originCoords||trip.originCoords} destinationCoords={trip.destinationCoords}
          routePath={navigationPath} policeRoute={policeRoute} navigationMode roadStyle
          maneuverMeters={nextTurn&&nextTurn.direction!=='straight'?nextTurn.meters:null}
          onCameraModeChange={setCameraMode}
          travelledDistanceKm={routeTravelledKm} totalRouteKm={routeDistanceKm}
          stops={outstandingStops} weatherPoints={rerouted?NO_MAP_ITEMS:trip.weatherPoints} roadAlerts={roadAlerts.alerts}
          centerOnUserRequest={centerRequest} tolls={rerouted?NO_MAP_ITEMS:trip.tolls??NO_MAP_ITEMS}
          tollVehicleType={vehicle.type}
          userLiveCoords={isGpsActive ? tracking.position?.coords:undefined}
          priceReminderPosition={isGpsActive ? tracking.position : null}
          userLastKnownCoords={tracking.lastKnownPosition?.coords}
          userGpsAccuracyMeters={isGpsActive?tracking.position?.accuracyMeters:undefined}
          userGpsTimestamp={isGpsActive?tracking.position?.timestamp:undefined}
          userHeadingDegrees={isGpsActive ? tracking.position?.headingDegrees : null}
          userDeviceHeadingDegrees={isGpsActive ? tracking.deviceHeadingDegrees : null}
          userSpeedMetersPerSecond={isGpsActive?tracking.position?.speedMetersPerSecond:null}
          showRainLayer={!rerouted&&trip.hasRainRisk}
          className="w-full h-full"/>
      </div>

      <div role="status" aria-label="Próxima orientação de navegação"
        className="rdv-nav-guidance" data-road-closed={blockedByClosure}>
        <span aria-hidden="true" className="rdv-nav-guidance-icon">
          {blockedByClosure?<AlertOctagon size={34} strokeWidth={1.5}/>:nextTurn?.direction==='left'?<CornerUpLeft size={34} strokeWidth={1.5}/>:
            nextTurn?.direction==='right'?<CornerUpRight size={34} strokeWidth={1.5}/>:
            nextTurn?.direction==='roundabout'?<RotateCcw size={34} strokeWidth={1.5}/>:
            nextTurn?.direction==='arrive'?<MapPin size={33} strokeWidth={1.5}/>:
            <ArrowUp size={35} strokeWidth={1.5}/>}
        </span>
        <span className="rdv-nav-guidance-copy">
          <strong>{blockedByClosure?'Interdição à frente':nextTurn?
            (nextTurn.meters>=1000?`${(nextTurn.meters/1000).toFixed(1).replace('.',',')} km`:`${nextTurn.meters} m`):
            isGpsActive?(recalculating?'Recalculando...':outsideCorridor?'Fora da rota':refreshingStopRoute?'Parada atendida':'Na rota'):'Aguardando GPS'}</strong>
          <span>{blockedByClosure ? (rerouteNotice === 'recalculating' ? 'Buscando desvio rodoviário' : 'Desvio rodoviário ainda indisponível') : nextTurn?<>
            <span>{nextTurn.direction==='right'?'À direita':nextTurn.direction==='left'?'À esquerda':
              nextTurn.direction==='roundabout'?'Na rotatória':
              nextTurn.direction==='arrive'?'Chegando ao destino':'Siga em frente'}</span>
            {nextTurn.road&&<> na <span>{nextTurn.road}</span></>}
          </>:isGpsActive?(recalculating?'Buscando nova rota pela sua posição':refreshingStopRoute?'Atualizando trajeto para as paradas restantes':outsideCorridor?(canAutoReroute(trip)?'Aguardando recálculo rodoviário':'Siga com atenção · recálculo indisponível'):usingLocalRoadGraph?'Acompanhe o traçado e a sinalização':'Siga a rota'):'Ative a localização para receber instruções'}</span>
        </span>
      </div>
      {(!isGpsActive||refreshingStopRoute||rerouteNotice!=='idle')&&
        <div className="rdv-nav-gps-status" aria-live="polite">
          <span aria-hidden="true">ⓘ</span>
          {!isGpsActive?(tracking.lastKnownPosition?'Aguardando GPS · última posição conhecida no mapa':
            tracking.error?'GPS indisponível · tente novamente':'Aguardando sinal de GPS'):''}
          {refreshingStopRoute?' Rota anterior mantida até atualizar':''}
          {rerouteNotice==='recalculating'?' Recalculando rota...':
            rerouteNotice==='updated'?' Rota atualizada':
            rerouteNotice==='unavailable'?' Rota anterior mantida':''}
        </div>}
      {offlineMapAvailable&&!offlineChipHidden&&!showRouteDetails&&!tracking.error&&<RouteOfflineMapControl compact
        routeId={routeMapId} tripId={trip.id} path={navigationPath} onDismiss={()=>setOfflineChipHidden(true)}/>}
      {usingLocalRoadGraph&&<div role="status" className="rdv-nav-route-warning">
        Trajeto offline sem orientações de conversão. Siga a sinalização das ruas e não manuseie o aparelho enquanto dirige.
        O tempo é estimado e não considera trânsito ao vivo ou restrições ausentes no pacote.
      </div>}
      {tracking.error&&<button type="button" onClick={tracking.retry}
        className="rdv-nav-retry">Tentar GPS novamente</button>}
      {upcoming&&<UpcomingRoadAlertBanner kind={upcoming.alert.kind} distanceKm={upcoming.distanceKm} alert={upcoming.alert}/>}

      <div className="rdv-nav-left-controls">
        {convoyId&&<ConvoyAlertButton convoyId={convoyId}
          current={activeConvoyAlert(ownConvoyMember)}
          sharingLocation={Boolean(ownConvoyMember?.isSharingLocation)}/>}
        <RoadAlertReporter
          location={isGpsActive?tracking.position:null} speedKmH={currentSpeed}
          onSubmitted={()=>{void roadAlerts.reload();}}/>
        <Speedometer position={isGpsActive?tracking.position:null}/>
      </div>
      <div className="rdv-nav-right-controls">
        <VoiceGuidanceControl guidance={nextTurn} roadAlert={upcoming?.alert??null} rerouteNotice={rerouteNotice}
          offRoute={outsideCorridor} blockedByClosure={blockedByClosure} gpsReady={isGpsActive} stopsRemaining={outstandingStops.length}/>
        <button type="button" aria-label="Centralizar mapa na minha localização"
          title={cameraMode==='exploring'?'Voltar a seguir o GPS':'Centralizar GPS'}
          onClick={()=>setCenterRequest(v=>v+1)} disabled={!isGpsActive}
          className="rdv-nav-map-button">
          <LocateFixed size={30} strokeWidth={2.1}/><span>Centrar</span>
        </button>
      </div>

      {/* Painel inferior da referência: ETA calculada, distância restante e três ações. */}
      <div className="rdv-nav-bottom">
        <div className="rdv-nav-trip-progress">
          <div className="rdv-nav-left-stat">
            <strong>{remainingMinutes} min</strong>
            <span>{remainingKm.toLocaleString('pt-BR',{minimumFractionDigits:1,maximumFractionDigits:1})} km {refreshingStopRoute?'estimados · atualizando rota':'restantes'}</span>
          </div>
          <button type="button" aria-label="Detalhes de clima e pedágios"
            aria-expanded={showRouteDetails} onClick={()=>setShowRouteDetails(v=>!v)}
            className="rdv-nav-eta-stat" title="Ver clima, pedágios e opções da viagem">
            <strong>{new Date(Date.now()+
              remainingMinutes*60000)
              .toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})}</strong>
            <span>{trip.isCircular?'de volta ao início':'chegada prevista'}</span>
          </button>
        </div>
        {policeRoute && <div className="rdv-nav-police-route">
          <ShieldAlert size={20} aria-hidden="true"/>
          <div role="status">
            <strong>Rota SOS · {policeRoute.distanceKm.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km</strong>
            <span>{policeRoute.station.name}</span>
          </div>
          <button type="button" aria-label="Remover rota policial" onClick={() => {
            onRemovePoliceRoute?.();
            if (isGpsActive) setCenterRequest(value => value + 1);
          }}><X size={17} aria-hidden="true"/></button>
        </div>}
        <div className="rdv-nav-bottom-actions">
          <button type="button" aria-label="Encerrar viagem" onClick={()=>setShowEndConfirm(true)}
            className="rdv-nav-bottom-button rdv-nav-end">
            <PowerOff size={16}/> <span>Encerrar</span>
          </button>
          <button type="button" onClick={()=>onOpenShareModal(trip)}
            className="rdv-nav-bottom-button">
            <Share2 size={16}/> <span>Compartilhar</span>
          </button>
          <button type="button" onClick={onOpenSos} aria-label="SOS"
            className="rdv-nav-bottom-button rdv-nav-sos">
            <ShieldAlert size={16}/> <span>SOS</span>
          </button>
        </div>
      </div>

      {showRouteDetails&&<div role="region" aria-label="Opções e condições do trajeto"
        className="rdv-nav-extra-panel">
        <div className="rdv-nav-extra-heading">
          <strong>Detalhes do trajeto</strong>
          <button type="button" aria-label="Fechar detalhes da rota"
            onClick={()=>setShowRouteDetails(false)}><ChevronDown size={17}/></button>
        </div>
        <RouteConditionsStatus trip={trip} conditions={conditions}/>
        {offlineMapAvailable&&<RouteOfflineMapControl routeId={routeMapId} tripId={trip.id} path={navigationPath}/>}
        {rerouted&&<p className="text-xs text-amber-800">Os dados de clima, combustível e pedágios do roteiro original podem estar desatualizados após o recálculo.</p>}
        {nextStop&&<p className="text-xs text-slate-700">Próxima parada: {nextStop.name}</p>}
        {!!trip.navigationVisitedStopIds?.length&&<p className="text-xs text-emerald-800">
          {trip.navigationVisitedStopIds.length} parada(s) concluída(s)
          {trip.navigationManualStopIds?.length?' (inclui conclusão manual)':''}
        </p>}
        {!!trip.navigationSkippedStopIds?.length&&<p className="text-xs text-amber-800">
          {trip.navigationSkippedStopIds.length} parada(s) ignorada(s)
        </p>}
        {stopNotice&&<p role="status" className="text-xs text-emerald-800">{stopNotice}</p>}
        {!!nextStop&&<div className="rdv-nav-stop-actions" aria-label="Gerenciar próxima parada">
          <p className="text-xs text-slate-700">Alterações somente com veículo parado e GPS recente.</p>
          <button type="button" className="rdv-nav-extra-action" disabled={!canMarkNext}
            onClick={()=>{setStopNotice(null);setStopError(null);setStopDecision('complete');}}>
            Concluir parada
          </button>
          <button type="button" className="rdv-nav-extra-action" disabled={!canSkipNext}
            onClick={()=>{setStopNotice(null);setStopError(null);setStopDecision('skip');}}>
            Pular parada
          </button>
          {!canEditStopped&&<p className="text-xs text-amber-800">
            Pare em local seguro para habilitar as alterações.
          </p>}
          {canEditStopped&&!canManageNext&&<p className="text-xs text-amber-800">
            Este roteiro não permite alterar paradas automaticamente.
          </p>}
        </div>}
        <div className="rdv-nav-extra-buttons">
          <button type="button" onClick={()=>setShowHomeConfirm(true)}
            className="rdv-nav-extra-action"><Home size={17}/> Traçar rota para casa</button>
          <button type="button" onClick={()=>setShowCompletionDialog(true)}
            className="rdv-nav-extra-action"><CheckCircle size={17}/> Concluir Viagem</button>
        </div>
      </div>}
      {stopDecision&&nextStop&&<div role="dialog" aria-modal="true"
        aria-label={stopDecision==='skip'?'Pular parada':'Concluir parada'}
        className="fixed inset-0 z-60 bg-black/60 flex items-center justify-center p-4">
        <div className="bg-white text-slate-900 rounded-2xl p-5 max-w-sm w-full space-y-4 shadow-xl">
          <h3 className="font-bold">{stopDecision==='skip'?'Pular esta parada?':'Confirmar parada concluída?'}</h3>
          <p className="text-sm text-slate-700">{nextStop.name}</p>
          <p className="text-xs text-slate-600">
            {stopDecision==='skip'
              ?'O RUAVO calculará uma rota rodoviária sem esta parada, mantendo as demais. Se não conseguir confirmar, o trajeto e as paradas continuarão como estão.'
              :'Registra a conclusão manual. Você precisa estar próximo da parada, com GPS preciso e veículo parado.'}
          </p>
          {stopError&&<p role="alert" className="text-xs text-red-700">{stopError}</p>}
          <div className="flex gap-3">
            <button type="button" className="p-3 border rounded-xl flex-1"
              onClick={cancelStopDecision}>Cancelar</button>
            <button type="button" className="p-3 bg-blue-700 text-white rounded-xl flex-1"
              disabled={stopBusy||!(stopDecision==='skip'?canSkipNext:canMarkNext)}
              onClick={()=>void confirmStopDecision()}>
              {stopBusy?'Recalculando...':stopDecision==='skip'?'Recalcular sem parada':'Confirmar chegada'}
            </button>
          </div>
        </div>
      </div>}
      {showGpsStopDialog && <div role="dialog" aria-modal="true" aria-label="GPS desligado para o app"
        className="fixed inset-0 z-[90] bg-black/60 flex items-center justify-center p-4">
        <div className="bg-white text-slate-900 rounded-2xl p-6 max-w-sm w-full shadow-xl space-y-5">
          <h3 className="text-lg font-bold">GPS desligado para o app</h3>
          <div className="flex gap-3">
            <button type="button" className="flex-1 p-3 border border-slate-400 rounded-xl"
              onClick={()=>setDismissedGpsStop(true)}>Fechar</button>
            <button type="button" className="flex-1 p-3 bg-blue-700 text-white rounded-xl"
              onClick={tracking.retry}>Reconectar</button>
          </div>
        </div>
      </div>}
      {showEndConfirm && <div role="dialog" aria-modal="true" aria-label="Encerrar viagem" className="fixed inset-0 z-60 bg-black/60 flex items-center justify-center p-4"><div className="bg-white rounded-2xl p-5 max-w-sm space-y-4"><h3 className="font-bold">Deseja encerrar a corrida?</h3><div className="flex gap-3"><button onClick={() => setShowEndConfirm(false)} className="p-3 border rounded-xl">Continuar viagem</button><button onClick={onEndTrip} className="p-3 bg-rose-700 text-white rounded-xl">Sim, encerrar</button></div></div></div>}

      {/* COMPLETION DIALOG (Requirement #7: Updates profile, vehicle, and achievements) */}
      {showCompletionDialog && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs animate-in fade-in">
          <div className="w-full max-w-md bg-white text-slate-900 rounded-3xl p-6 space-y-4 shadow-2xl">
            {unlockedCelebration ? (
              <div className="text-center space-y-3 py-4">
                <div className="w-16 h-16 rounded-3xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto text-2xl">
                  🏆
                </div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Viagem Concluída com Sucesso!
                </h3>
                <p className="text-xs text-slate-600">
                  Parabéns! Sua quilometragem foi computada no perfil e nas estatísticas do veículo.
                </p>
                <div className="p-3 bg-amber-50 rounded-2xl border border-amber-200 text-xs text-amber-950 font-bold">
                  {unlockedCelebration.map(a => `🎖️ Nova Medalha: ${a.title}`).join(' · ')}
                </div>
                <button
                  onClick={() => {
                    setShowCompletionDialog(false);
                    onClose();
                  }}
                  className="w-full py-3 rounded-2xl bg-emerald-600 text-white font-bold text-xs"
                >
                  Continuar
                </button>
              </div>
            ) : (
              <>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <CheckCircle className="w-5 h-5 text-emerald-600" />
                  <span>Finalizar e Registrar Viagem</span>
                </h3>

                <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Quilometragem realizada:</span>
                    <strong className="text-slate-900 text-sm">{distanceTraveledKm.toFixed(2)} km pelo GPS</strong>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Veículo utilizado:</span>
                    <strong className="text-slate-900">{vehicle.nickname || vehicle.model}</strong>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <button
                    onClick={() => setShowCompletionDialog(false)}
                    className="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs hover:bg-slate-50"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={handleFinish}
                    disabled={!canFinish}
                    className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs hover:bg-emerald-700"
                  >
                    Confirmar Chegada
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* CONFIRMAÇÃO PARA VOLTAR PRA CASA */}
      {showHomeConfirm && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs animate-in fade-in">
          <div className="w-full max-w-sm bg-white text-slate-900 rounded-3xl p-5 border border-slate-200 shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto shadow-xs">
              <Home className="w-6 h-6 stroke-[2.2]" />
            </div>

            <div className="text-center space-y-1">
              <h3 className="text-sm font-extrabold text-slate-900">
                Traçar Rota para Casa?
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                Deseja recalcular a navegação agora para o seu endereço residencial cadastrado?
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowHomeConfirm(false)}
                className="py-2.5 px-3 rounded-xl border border-slate-200 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowHomeConfirm(false);
                  onReturnHome();
                }}
                className="py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold transition-colors shadow-md shadow-blue-600/20 cursor-pointer"
              >
                Sim, Ir pra Casa
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

