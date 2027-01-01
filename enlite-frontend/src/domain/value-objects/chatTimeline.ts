import type { ChatDelivery, ChatMessage, ChatReceipt, ChatTimelineEntry, PendingChatMessage } from '../entities/Chat';

/** `x-client-id` is readable by every participant, so the author is part of the identity. */
const sentKey = (m: { account: string; clientId: string | null }) => `${m.account}:${m.clientId}`;

const isDelivered = (entry: ChatTimelineEntry): entry is ChatMessage => entry.seq !== null;

/** Each `seq` once, in order; the engine's message replaces the pending one of the same `clientId`. */
export function mergeBySeq(timeline: ChatTimelineEntry[], incoming: ChatTimelineEntry[]): ChatTimelineEntry[] {
  const delivered = new Map<number, ChatMessage>();
  const pending = new Map<string, PendingChatMessage>();
  for (const entry of [...timeline, ...incoming]) {
    if (isDelivered(entry)) delivered.set(entry.seq, entry);
    else pending.set(entry.clientId, entry);
  }
  const confirmed = new Set([...delivered.values()].filter((m) => m.clientId).map(sentKey));
  return [
    ...[...delivered.values()].sort((a, b) => a.seq - b.seq),
    ...[...pending.values()].filter((p) => !confirmed.has(sentKey(p))),
  ];
}

/** What left without an answer and is not in the history. A refused message is not resent by itself. */
export function pendingToResend(pending: PendingChatMessage[], timeline: ChatTimelineEntry[]): PendingChatMessage[] {
  const confirmed = new Set(timeline.filter(isDelivered).map(sentKey));
  return pending.filter((p) => p.status === 'pending' && !confirmed.has(sentKey(p)));
}

/** Only receipts of another account count. */
export function deliveryOf(message: ChatMessage, receipts: ChatReceipt[], myAccount: string): ChatDelivery {
  const others = receipts.filter((r) => r.account !== myAccount && r.seq >= message.seq);
  if (others.some((r) => r.kind === 'read')) return 'read';
  return others.length > 0 ? 'received' : 'sent';
}
