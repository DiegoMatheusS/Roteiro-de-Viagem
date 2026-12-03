/** Helpers for the admin "Adicionar ponto" sheet in the mobile app. */
export const validHouseNumber = (value: string) => !value.trim() || /^\d{1,6}[a-z]?$/i.test(value.trim());

export function adminPlaceAddress({ street, number, city, uf }: { street: string; number: string; city: string; uf: string }): string {
  const road = street.trim(), house = number.trim();
  const place = [city.trim(), uf.trim()].filter(Boolean).join(' - ');
  return [road && house ? `${road}, ${house}` : road, place].filter(Boolean).join(', ').slice(0, 250);
}

export const adminPlaceName = (name: string, kindLabel: string) => (name.trim() || kindLabel).slice(0, 150);
