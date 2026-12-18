/** Rota pronta de férias ("Para passear nas férias" no Explorar), cadastrada
 * no admin: título, descrição e paradas em ordem. A parada pode apontar para
 * um lugar já cadastrado (placeId) ou ser uma cidade/ponto com coordenada. */
export interface VacationRouteStop {
  id: string;
  placeId?: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  stayMinutes: number;
}
export interface VacationRoute {
  id: string;
  title: string;
  description: string;
  state: string;
  icon: string;
  published: boolean;
  sortOrder: number;
  stops: VacationRouteStop[];
  ratingAverage: number | null;
  ratingCount: number;
  myRating?: number | null;
  myComment?: string;
}
export interface VacationRouteRating {
  routeId: string;
  userId: string;
  displayName: string;
  rating: number;
  comment: string;
  commentRemoved: boolean;
  updatedAt: string;
}
export const VACATION_ROUTE_ICONS = [
  { id: 'luggage', label: 'Mala de viagem' },
  { id: 'waves', label: 'Praia e mar' },
  { id: 'mountain', label: 'Serra e montanha' },
  { id: 'droplets', label: 'Águas e cachoeiras' },
  { id: 'landmark', label: 'Cidade histórica' },
  { id: 'trees', label: 'Natureza' },
  { id: 'route', label: 'Estrada' },
] as const;
