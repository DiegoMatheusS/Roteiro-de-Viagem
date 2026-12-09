import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ActiveTripModal} from '../../src/components/ActiveTripModal';
import {ConvoyAlertNotifier} from '../../src/components/ConvoyAlertNotifier';
import {convoyService} from '../../src/services/convoyService';
import {createRoadDraft} from '../../src/services/touristCircuit';
import type {ConvoySession,Vehicle} from '../../src/types';
import '../../src/index.css';

const vehicle:Vehicle={id:'fixture',type:'car',brand:'Teste',model:'Carro',nickname:'Carro',year:2026,
  fuelType:'gasolina',tankCapacityLiters:40,maxPassengers:4,odometerKm:0,
  consumption:{referenceUrban:10,referenceHighway:12,referenceAverage:11,userConfigured:11,source:'teste',sourceDate:'2026'}};
const params=new URLSearchParams(location.search);
const convoyId=params.get('convoy')!,me=params.get('me')!;
const position:[number,number]=JSON.parse(params.get('pos')||'[0,0.002]');
const path:[number,number][]=[[0,0],[0,.01],[.01,.01]];
const trip={...createRoadDraft({originName:'Saída',originCoords:path[0],destinationName:'Mirante',destinationCoords:path[2],
  vehicle,circular:false,limits:{mode:'destination'}}),routePath:path,routingSource:'OSRM' as const,distanceKm:2.2,durationMinutes:6,
  routeSteps:[{coords:path[0],distanceFromStartKm:0,type:'depart',name:'Saída'},{coords:path[1],distanceFromStartKm:1.1,type:'turn',modifier:'left',name:'Rua do Comboio'},
    {coords:path[2],distanceFromStartKm:2.2,type:'arrive',name:'Mirante'}]};

function Fixture(){
  const [convoy,setConvoy]=useState<ConvoySession|null>(null);
  useEffect(()=>{
    const load=()=>void convoyService.getConvoy(convoyId).then(setConvoy).catch(()=>{});
    const changed=()=>{const c=convoyService.getConvoys().find(x=>x.id===convoyId);if(c)setConvoy(c);};
    load();const timer=setInterval(load,1500);window.addEventListener('rdv:convoys-changed',changed);
    return()=>{clearInterval(timer);window.removeEventListener('rdv:convoys-changed',changed);};
  },[]);
  if(!convoy)return <p>Carregando comboio…</p>;
  return <>
    <ActiveTripModal isOpen trip={trip} vehicle={vehicle}
      convoyParticipants={convoy.participants} meetingPoints={convoy.meetingPoints}
      convoyId={convoy.id} convoyViewerId={me}
      tracking={{status:'ready',lastKnownPosition:null,error:null,gpsStoppedByUser:false,retry:()=>{},distanceKm:.2,speedKmH:0,deviceHeadingDegrees:null,
        position:{coords:position,accuracyMeters:5,speedMetersPerSecond:0,headingDegrees:0,timestamp:Date.now()}}}
      conditions={{busy:false,weatherError:'',tollError:'',refresh:()=>{}}}
      onClose={()=>{}} onEndTrip={()=>{}} onCompleteTrip={()=>({newAchievements:[],leveledUp:false})}
      onOpenSos={()=>{}} onOpenShareModal={()=>{}} onReturnHome={()=>{}}
      onNavigationReroute={()=>{}} onStopVisited={()=>{}} onManualStopComplete={()=>false} onSkipStop={()=>false}/>
    <ConvoyAlertNotifier viewerId={me}/>
  </>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
