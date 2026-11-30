/**
 * Vocabulário e constantes do desfecho de uma linha da `messaging_outbox` (spec 103, DF-11).
 *
 * Mora no DOMÍNIO, fora do `OutboxProcessor`, de propósito: o guard de convite e o processador
 * importam daqui sem ciclo (um ciclo de import deixaria a constante `undefined` no topo do módulo
 * e o `LIKE 'undefined%'` passaria calado).
 */

/** Retorno de `IMessagingService` quando o provedor pode ter processado e o cliente não soube (sem resposta HTTP, ou 5xx). */
export const PROVIDER_NO_RESPONSE_ERROR = 'provider no response';

/** Prefixo de `messaging_outbox.error` quando o desfecho do envio é desconhecido: a linha NUNCA é re-tentada. */
export const UNKNOWN_OUTCOME_PREFIX = 'unknown outcome:';

/** `error` gravado quando o processo morreu entre o provedor e o `UPDATE` final (`sending` velho). */
export const UNKNOWN_OUTCOME_CRASH = `${UNKNOWN_OUTCOME_PREFIX} crash during send`;

/** `error` gravado quando o provedor não respondeu (DF-6). */
export const UNKNOWN_OUTCOME_NO_RESPONSE = `${UNKNOWN_OUTCOME_PREFIX} ${PROVIDER_NO_RESPONSE_ERROR}`;

/** Minutos em `sending` a partir dos quais a linha é dada como "processo morreu" (DF-7). */
export const STALE_SENDING_MINUTES = 10;

/** Carência do sweep: `pending` com menos que isto tem a Cloud Task viva como dona (DF-2). */
export const SWEEP_GRACE_MINUTES = 15;

/** Máximo de envios por execução do sweep (DF-3). */
export const SWEEP_BATCH_SIZE = 25;

/** Idade máxima de uma linha `pending` (era `OutboxProcessor.ts:12`). */
export const MAX_PENDING_AGE_DAYS = 7;

/**
 * Status HTTP que o provedor devolveu; `undefined` = a exceção não traz resposta (timeout, conexão caída).
 * Ambíguo = sem status OU 5xx (o provedor pode ter processado). Recusa = 4xx, inclusive 429 (DF-6).
 */
export function isAmbiguousProviderStatus(status: unknown): boolean {
  return typeof status !== 'number' || status >= 500;
}
