import React from 'react';
import {createRoot} from 'react-dom/client';
import {ToursTab} from '../../src/components/ToursTab';
import '../../src/index.css';
import '../../src/role-figma.css';
import '../../src/ruavo-dark-theme.css';
import 'leaflet/dist/leaflet.css';

if(new URLSearchParams(location.search).get('theme')==='dark')document.documentElement.dataset.roleTheme='dark';
createRoot(document.getElementById('root')!).render(<ToursTab currentVehicle={null}
  savedTripIds={[]} onStartTrip={()=>{}} onSaveTrip={()=>{}}/>);
