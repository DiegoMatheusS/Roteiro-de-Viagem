export interface LodgingRate {
  price: number;
  observedAt: string;
}

export interface PendingLodgingRate extends LodgingRate {
  id: string;
  placeName: string;
  contributor: string;
}

export function isLodgingKind(kind: string): boolean {
  return kind === 'hotel' || kind === 'inn';
}
