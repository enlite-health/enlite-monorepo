/**
 * Sweep of the chat events (spec 148, DF-8), the only scheduled owner of their delivery. `sweepPendingByEvent` filters by name,
 * so the backlog of any other event (invites, mirrors) is out of reach. A name without a handler yet is marked failed by the
 * processor, never processed.
 */
import type { DomainEventProcessor } from '@shared/events/DomainEventProcessor';
import { logger } from '@shared/logging';

const REVOKE_EVENT = 'chat_access.revoke_requested';
/** DF-6: a failed revocation is retried this long after the event was written, then it is given up with an error. */
const REVOKE_RETRY_HOURS = 24;

export const CHAT_EVENTS = ['patient_chat.sync_requested', REVOKE_EVENT] as const;

export async function sweepChatEvents(processor: DomainEventProcessor): Promise<{
  processed: number;
  total: number;
  expired: number;
  byEvent: Record<string, { processed: number; total: number }>;
}> {
  const byEvent: Record<string, { processed: number; total: number }> = {};
  let processed = 0;
  let total = 0;
  for (const eventName of CHAT_EVENTS) {
    const retryFailedHours = eventName === REVOKE_EVENT ? REVOKE_RETRY_HOURS : 0;
    const result = await processor.sweepPendingByEvent(eventName, 1, 50, retryFailedHours);
    byEvent[eventName] = result;
    processed += result.processed;
    total += result.total;
  }
  const expired = await processor.expireFailedByEvent(REVOKE_EVENT, REVOKE_RETRY_HOURS);
  for (const eventId of expired) logger.error({ msg: '[sweep-chat] chat access revocation not delivered within 24h', eventId });
  return { processed, total, expired: expired.length, byEvent };
}
