import { MAX_PENDING_AGE_DAYS, STALE_SENDING_MINUTES } from '@modules/notification/domain/outboxOutcome';

/**
 * Fragmentos de SQL do estado da `messaging_outbox` (spec 103, DF-11). `a` é o alias da tabela na query de quem usa.
 * As constantes são inteiros do código (nunca entrada externa), por isso entram interpoladas.
 */

/** Instante em que a linha passa a valer para o sweep. Hoje é `created_at`; a spec 105 troca por `COALESCE(not_before, created_at)`. */
export const outboxDueAtSql = (a: string): string => `${a}.created_at`;

/** Linha `sending` há mais de `STALE_SENDING_MINUTES`: o processo pode ter morrido entre o provedor e o `UPDATE` final. */
export const staleSendingSql = (a: string): string =>
  `${a}.status = 'sending' AND ${a}.processed_at < NOW() - (${STALE_SENDING_MINUTES} * INTERVAL '1 minute')`;

/**
 * Convite de vaga VIVO na outbox (spec 106, DF-4 / N2): dono único. `a` é o alias da outbox; `excludeOutboxId`
 * é um placeholder (ex.: '$3') opcional que tira a própria linha (a spec 105 o usa no envio).
 * Vivo = `sending` que não é velha OU `pending` com a Cloud Task ainda dona (devida há menos de 2 h) e dentro da idade máxima.
 */
export const liveInviteReservationSql = (a: string, excludeOutboxId?: string): string => {
  const excl = excludeOutboxId ? ` AND ${a}.id <> ${excludeOutboxId}` : '';
  return `(((${a}.status = 'sending' AND NOT (${staleSendingSql(a)}))
    OR (${a}.status = 'pending'
        AND ${outboxDueAtSql(a)} >= NOW() - INTERVAL '2 hours'
        AND ${a}.created_at >= NOW() - (${MAX_PENDING_AGE_DAYS} * INTERVAL '1 day')))${excl})`;
};
