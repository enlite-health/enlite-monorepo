// Raio do convite (spec 123 DF-5, SUP-6). Puro: as distâncias vêm calculadas pelo matchmaking.
export const NEAR_RADIUS_KM = 5;
export const FAR_RADIUS_KM = 10;
export const MIN_NEAR_RECEIVERS = 50;

/** Sem distância (AT ou vaga sem coordenadas) não prova que está no raio. */
export const withinRadius = (distanceKm: number | null, radiusKm: number): boolean =>
  distanceKm !== null && distanceKm <= radiusKm;

/** 5 km; 10 km se há < 50 ATs que PODEM RECEBER a ≤ 5 km (a lista já vem filtrada por `canReceive`, SUP-6). */
export function inviteRadiusKm(receiverDistancesKm: ReadonlyArray<number | null>): number {
  const near = receiverDistancesKm.filter((d) => withinRadius(d, NEAR_RADIUS_KM)).length;
  return near >= MIN_NEAR_RECEIVERS ? NEAR_RADIUS_KM : FAR_RADIUS_KM;
}
