export const PLACE_KINDS = [
  { id: 'fuel', label: 'Posto de combustível', icon: '⛽' },
  { id: 'police', label: 'Delegacia ou posto policial', icon: '👮' },
  { id: 'restaurant', label: 'Restaurante', icon: '🍽️' },
  { id: 'toll', label: 'Pedágio', icon: '🛣️' },
  { id: 'supermarket', label: 'Mercado', icon: '🛒' },
  { id: 'shopping', label: 'Shopping', icon: '🛍️' },
  { id: 'waterfall', label: 'Cachoeira', icon: '🏞️' },
  { id: 'lake', label: 'Lago, lagoa e represa', icon: '🌊' },
  { id: 'inn', label: 'Pousada', icon: '🛏️' },
  { id: 'cafe', label: 'Café', icon: '☕' },
  { id: 'hotel', label: 'Hotel', icon: '🏨' },
  { id: 'city', label: 'Cidade ou destino', icon: '📍' },
  { id: 'viewpoint', label: 'Mirante', icon: '🌄' },
  { id: 'peak', label: 'Pico ou montanha', icon: '⛰️' },
  { id: 'lighthouse', label: 'Farol', icon: '🗼' },
  { id: 'park', label: 'Parque', icon: '🌳' },
  { id: 'square', label: 'Praça', icon: '🛝' },
  { id: 'museum', label: 'Museu', icon: '🏛️' },
  { id: 'theatre', label: 'Teatro', icon: '🎭' },
  { id: 'scenic_road', label: 'Estrada cênica', icon: '🛣️' },
  { id: 'tourist_street', label: 'Rua ou avenida turística', icon: '🚶' },
  { id: 'bridge', label: 'Ponte famosa', icon: '🌉' },
  { id: 'church', label: 'Igreja ou santuário', icon: '⛪' },
  { id: 'landmark', label: 'Monumento e patrimônio', icon: '🏛️' },
  { id: 'historic', label: 'Local histórico', icon: '🏰' },
  { id: 'beach', label: 'Praia', icon: '🏖️' },
  { id: 'trail', label: 'Trilha', icon: '🥾' },
  { id: 'nature_reserve', label: 'Reserva natural', icon: '🌿' },
  { id: 'attraction', label: 'Outra atração turística', icon: '📍' },
  { id: 'other', label: 'Outro estabelecimento', icon: '📍' }
] as const;
export const TOURIST_PLACE_KINDS = ['city', 'waterfall', 'lake', 'viewpoint', 'peak', 'lighthouse', 'park', 'square', 'museum', 'theatre', 'scenic_road', 'tourist_street', 'bridge', 'church', 'landmark', 'historic', 'beach', 'trail', 'nature_reserve', 'attraction'] as const;
export const TOURISM_PURPOSES = [
  { id: 'vacation', label: 'Ideal para férias' },
  { id: 'day_trip', label: 'Passeio comum' }
] as const;
export type TourismPurpose = typeof TOURISM_PURPOSES[number]['id'];
export const isTouristPlace = (kind: string) => (TOURIST_PLACE_KINDS as readonly string[]).includes(kind);
export interface Municipality {
  code: number; name: string; uf: string; coords: [number, number];
}
export interface Place {
  id: string; name: string; kind: typeof PLACE_KINDS[number]['id']; lat: number; lng: number;
  address: string; sourceUrl: string; description: string; website: string; phone: string;
  active: boolean; openingHours?: string; managed?: boolean; tourismPurpose?: TourismPurpose;
  /** Where the car should stop (parking or entrance). Routes end here when set. */
  arrivalLat?: number; arrivalLng?: number;
  /** Radius used to show hotels, inns and fuel stations near the destination. */
  supportRadiusKm?: number;
}
export interface PlaceComment {
  id: string; body: string; displayName: string; createdAt: string; status: string;
  placeId?: string; placeName?: string;
}
export interface PriceHistory {
  id: string; fuelType: string; customLabel?: string; price: number; observedAt: string;
  publishedAt?: string; status: string; contributor: string; reviewer?: string;
}
export interface ReviewPhoto {
  id: string; stationId: string; stationName: string; address: string; createdAt: string;
  observedAt: string; contributor: string; status: string; history: PriceHistory[];
}
export interface PendingPrice extends PriceHistory { stationId: string; stationName: string; address: string; photoId?: string }
export interface AdminUser {
  id: string; displayName: string; email: string; role: string; createdAt: string; blockedAt?: string;
}
export interface PageResult<T> { items: T[]; total: number; page: number; pageSize: number }
