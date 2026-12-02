/** Alertas de trânsito enviados pela comunidade, publicados apenas após moderação. */
export const ROAD_ALERT_TYPES = [
  { id: 'pothole', label: 'Buraco na pista', icon: '🕳️' },
  { id: 'broken_vehicle', label: 'Veículo parado / quebrado', icon: '🚗' },
  { id: 'accident', label: 'Acidente na pista', icon: '🚨' },
  { id: 'speed_camera', label: 'Radar de velocidade', icon: '📷' },
  { id: 'road_obstruction', label: 'Obstáculo na via', icon: '🚧' },
  { id: 'flooded_road', label: 'Alagamento', icon: '🌊' },
  { id: 'police_presence', label: 'Policiamento', icon: '👮' },
  { id: 'robbery', label: 'Roubo ou assalto', icon: '🦹' },
  { id: 'roadworks', label: 'Obras na via', icon: '🚧' },
  { id: 'congestion', label: 'Congestionamento', icon: '🚗' },
  { id: 'heavy_rain', label: 'Chuva forte', icon: '🌧️' },
  { id: 'oil_spill', label: 'Óleo na pista', icon: '🛢️' }
] as const;
export type RoadAlertType = typeof ROAD_ALERT_TYPES[number]['id'];
export type RoadAlertStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type RadarKind = 'FIXED'|'SECTION'|'RED_LIGHT';
export const RADAR_SOURCES = {
  pardal: { label: 'Pardal', url: 'https://github.com/murkiriel/pardal' },
  'der-sp': { label: 'DER-SP', url: 'https://dersp.der.sp.gov.br/WebSite/MalhaRodoviaria/PesquisaRadar.aspx' },
  dnit: { label: 'DNIT', url: 'https://servicos.dnit.gov.br/multas/informacoes/equipamentos-fiscalizacao' },
  antt: { label: 'ANTT', url: 'https://dados.antt.gov.br/pt_BR/dataset/radar' },
  prf: { label: 'PRF', url: 'https://www.gov.br/prf/pt-br/assuntos/fiscalizacao-de-velocidade/radares-fixos' }
} as const;
export type RadarSource = keyof typeof RADAR_SOURCES;
export type OfficialRadarSource = Exclude<RadarSource, 'pardal'>;
export interface RoadAlert {
  id: string;
  kind: RoadAlertType;
  lat: number;
  lng: number;
  note: string;
  createdAt: string;
  expiresAt: string;
  status?: RoadAlertStatus;
  submittedBy?: string;
  reviewedAt?: string | null;
  source?: RadarSource;
  cameraKind?: RadarKind;
  limitKmh?: number | null;
  directionDegrees?: number | null;
  directionLabel?: string;
  cameraRoad?: string;
  cameraKm?: number;
  dataSource?: string;
  datasetUpdatedAt?: string;
}
export const ROAD_ALERT_TTL_MS: Record<RoadAlertType, number> = {
  pothole: 14 * 86400000,
  broken_vehicle: 2 * 3600000,
  accident: 3 * 3600000,
  speed_camera: 30 * 86400000,
  road_obstruction: 3 * 3600000,
  flooded_road: 6 * 3600000,
  police_presence: 2 * 3600000,
  robbery: 3 * 3600000,
  roadworks: 3 * 3600000,
  congestion: 3600000,
  heavy_rain: 3600000,
  oil_spill: 3 * 3600000
};
