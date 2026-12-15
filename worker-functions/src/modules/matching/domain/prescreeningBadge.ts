type When = string | Date | null | undefined;

export interface PrescreeningBadgeInput {
  source: string | null | undefined;
  stage: string | null | undefined;
  /** Status da linha mais recente de talentum_prescreenings do par (null = sem linha). */
  latestTalentumStatus: string | null | undefined;
  latestTalentumUpdatedAt: When;
  /** Recibo mais recente do serviço de pré-screening para o par (prescreening_event_receipt.received_at). */
  serviceReceiptAt: When;
  /** A sessão MAIS RECENTE do serviço para o par já recebeu COMPLETED (prescreening_event_receipt). */
  serviceSessionCompleted?: boolean | null;
  /** Veredito final (ANALYZED com label ≠ PENDING) dessa mesma sessão, ou null se ainda não chegou. */
  serviceSessionVerdict?: string | null;
}

const ms = (d: When): number => (d == null ? Number.NEGATIVE_INFINITY : new Date(d).getTime());

/**
 * Selo do card (DF-9, spec 120): função da ETAPA + origem. Só card de origem 'talentum' tem selo;
 * o ramo PENDING só vale enquanto o serviço de pré-screening não mandou recibo mais novo que a linha
 * PENDING — depois disso a etapa manda. Antes vivia como CASE WHEN dentro do SQL do WJAFunnelController.
 */
export function prescreeningBadge(i: PrescreeningBadgeInput): string | null {
  if (i.source !== 'talentum') return null;
  // Paridade (spec 120): a Talentum mostrava "Analizando..." entre concluir e o veredito. O serviço emite COMPLETED e ANALYZED
  // juntos, mas a entrega é independente (Pub/Sub): até o veredito chegar, o card de origem serviço também fica PENDING.
  if (i.serviceSessionCompleted && !i.serviceSessionVerdict) return 'PENDING';
  const pendingStillValid =
    i.latestTalentumStatus === 'PENDING' && !(ms(i.serviceReceiptAt) > ms(i.latestTalentumUpdatedAt));
  return pendingStillValid ? 'PENDING' : (i.stage ?? null);
}
