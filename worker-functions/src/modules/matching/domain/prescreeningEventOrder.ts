export interface EventOrderPoint { status: string; rank: number; occurredAt: string }

/**
 * Ordem de chegada do Pub/Sub não é garantida. `rank` vem de `talentum_status_precedence` (uma fonte só, o banco).
 * `stale` só quando o rank empata e o evento é mais antigo que o anterior; empate de data grava o novo.
 */
export function resolveEventOrder(
  prior: EventOrderPoint | null,
  incoming: EventOrderPoint,
): { stale: boolean; finalStatus: string } {
  if (!prior) return { stale: false, finalStatus: incoming.status };
  const stale = incoming.rank === prior.rank && Date.parse(incoming.occurredAt) < Date.parse(prior.occurredAt);
  return { stale, finalStatus: incoming.rank >= prior.rank ? incoming.status : prior.status };
}
