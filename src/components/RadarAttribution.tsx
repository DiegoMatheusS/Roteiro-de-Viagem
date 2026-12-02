import {RADAR_SOURCES,type RoadAlert} from '../types/roadAlerts';

export function RadarAttribution({alert}:{alert:RoadAlert}){
  if(!alert.source)return null;
  const source=RADAR_SOURCES[alert.source];
  if(!source)return null;
  const location=[alert.cameraRoad,
    alert.cameraKm==null?null:`km ${alert.cameraKm.toLocaleString('pt-BR',{maximumFractionDigits:3})}`,
    alert.directionLabel].filter(Boolean).join(' · ');
  return <div className="mt-2 space-y-1 text-[11px] text-slate-500" data-testid="radar-source">
    {location&&<p>{location}</p>}
    <p><a href={source.url} target="_blank" rel="noreferrer" className="underline">{source.label}</a>
      {alert.dataSource?` · ${alert.dataSource}`:''}
      {alert.source==='pardal'&&<> · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer" className="underline">ODbL 1.0</a></>}
    </p>
    {alert.datasetUpdatedAt&&<p>{alert.source==='pardal'?'Base atualizada em':'Base importada em'} {new Date(alert.datasetUpdatedAt).toLocaleDateString('pt-BR')}. A sinalização da via prevalece.</p>}
  </div>;
}
