import { STALE_SENDING_MINUTES } from '@modules/notification/domain/outboxOutcome';

/**
 * Fragmentos de SQL do estado da `messaging_outbox` (spec 103, DF-11). `a` é o alias da tabela na query de quem usa.
 * As constantes são inteiros do código (nunca entrada externa), por isso entram interpoladas.
 */

/** Instante em que a linha passa a valer para o sweep. Hoje é `created_at`; a spec 105 troca por `COALESCE(not_before, created_at)`. */
export const outboxDueAtSql = (a: string): string => `${a}.created_at`;

/** Linha `sending` há mais de `STALE_SENDING_MINUTES`: o processo pode ter morrido entre o provedor e o `UPDATE` final. */
export const staleSendingSql = (a: string): string =>
  `${a}.status = 'sending' AND ${a}.processed_at < NOW() - (${STALE_SENDING_MINUTES} * INTERVAL '1 minute')`;
