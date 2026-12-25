import { CONFIG } from '../config.js';

const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

/**
 * Delivery ETA = max(prep_minutes) + travel_minutes(distance_km)
 * Travel model: ~2.5 min per km urban delivery speed + 4 min pickup/handoff,
 * capped at a reasonable upper bound for cross-city edge cases only when displaying.
 */
export function calculateTravelMinutes(distanceKm: number): number {
  return Math.max(4, Math.ceil(distanceKm * 2.5 + 4));
}

export function calculateEtaMinutes(prepMinutes: number, distanceKm: number): number {
  return Math.ceil(prepMinutes + calculateTravelMinutes(distanceKm));
}

export function calculateDeliveryFee(subtotal: number, distanceKm: number | null): number {
  if (subtotal <= 0) return 0;
  if (subtotal >= CONFIG.deliveryFreeThreshold) return 0;
  const km = Math.max(1, distanceKm ?? 2);
  return Math.min(99, Math.round(CONFIG.deliveryBaseFee + Math.max(0, km - 2) * CONFIG.deliveryPerKmFee));
}

export function calculateTax(subtotal: number): number {
  return Math.round(subtotal * CONFIG.taxRate);
}
