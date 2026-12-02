import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {InteractiveMap} from '../../src/components/InteractiveMap';
import type {ConvoyParticipant,MeetingPoint} from '../../src/types';
import type {RoadAlert} from '../../src/types/roadAlerts';
import '../../src/index.css';
import 'leaflet/dist/leaflet.css';
const path:[number,number][]=[[-23.55,-46.63],[-23.555,-46.625],[-23.56,-46.62]];
const now=new Date().toISOString();
const radarFixture=new URLSearchParams(location.search).get('radars');
const radars:RoadAlert[]=radarFixture!==null?[{
  id:'radar:fixture',kind:'speed_camera',cameraKind:'FIXED',lat:-23.557,lng:-46.623,
  limitKmh:60,note:'Radar fixo · 60 km/h',createdAt:now,
  ...(radarFixture==='official'?{source:'der-sp',cameraRoad:'SP-055',cameraKm:42.5,directionLabel:'Leste'}:
    {source:'pardal',dataSource:'CET-SP+OSM'}),
  datasetUpdatedAt:now,expiresAt:new Date(Date.now()+86400000).toISOString()
}]:[];
const people:ConvoyParticipant[]=[
  {id:'owner',name:'Organizador',vehicleType:'car',isOrganizer:true,isSharingLocation:true,
    coords:[-23.552,-46.628],lastLocationTimestamp:now,joinedAt:now},
  {id:'rider',name:'Participante',vehicleType:'motorcycle',isOrganizer:false,isSharingLocation:true,
    coords:[-23.554,-46.626],lastLocationTimestamp:now,joinedAt:now}
];
const meetings:MeetingPoint[]=[{id:'meeting',title:'Ponto de encontro',category:'minha_escolha',
  coords:[-23.547,-46.626],order:1,confirmedArrivedParticipantIds:[]}];
function Fixture(){
  const [participants,setParticipants]=useState(people);
  return <><div style={{position:'relative',width:390,height:620}}><InteractiveMap routePath={path}
    convoyParticipants={participants} meetingPoints={meetings} roadAlerts={radars} showFuelStations={false}
    userLiveCoords={radars.length?path[1]:undefined} followUser={radars.length?false:undefined}/>
    {radars.length>0&&<button hidden data-testid="radar-menu-overlap" style={{position:'absolute',zIndex:25,width:46,height:46}}
      onClick={event=>{event.currentTarget.dataset.clicked='true';}}>Menu</button>}</div>
    <button onClick={()=>setParticipants(current=>current.map(person=>person.id==='rider'?
      {...person,coords:[-23.553,-46.624],lastLocationTimestamp:new Date().toISOString()}:person))}>Mover participante</button>
  </>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
