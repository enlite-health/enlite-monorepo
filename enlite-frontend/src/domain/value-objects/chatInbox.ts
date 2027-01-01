import type {
  ChatConversation,
  ChatConversationKind,
  ChatMessage,
  ChatParticipantRole,
  ChatReceipt,
  ChatTimelineEntry,
} from '../entities/Chat';

export const CONVERSATION_KIND_FILTERS = ['case_providers'] as const satisfies readonly ChatConversationKind[];

export function visibleConversations(items: ChatConversation[], kind: ChatConversationKind): ChatConversation[] {
  return items.filter((item) => item.kind === kind);
}

/** Most recent first, no activity at the end, ties by `id`. */
export function byLastActivity(a: ChatConversation, b: ChatConversation): number {
  const time = (c: ChatConversation) => (c.lastActivityAt ? Date.parse(c.lastActivityAt) : 0);
  return time(b) - time(a) || a.id.localeCompare(b.id);
}

export function unreadOf(conversation: ChatConversation): number {
  return Math.max(0, conversation.lastSeq - conversation.readSeq);
}

/** `null` = the account is no longer a participant. */
export function authorRoleOf(conversation: ChatConversation, account: string): ChatParticipantRole | null {
  return conversation.participants.find((p) => p.account === account)?.role ?? null;
}

export const INBOX_FILTERS = ['all', 'unread', 'teams'] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

/** A read of mine made elsewhere arrives as a receipt, maybe before the list carries it. */
export function unreadWithReceipts(conversation: ChatConversation, receipts: Record<string, ChatReceipt[]>): number {
  const own = receipts[conversation.id]?.find((r) => r.kind === 'read' && r.account === conversation.myAccount);
  return unreadOf({ ...conversation, readSeq: Math.max(conversation.readSeq, own?.seq ?? 0) });
}

/** The selected conversation stays under `unread`, so reading it does not pull it off the screen. */
export function filterInbox(
  items: ChatConversation[],
  filter: InboxFilter,
  selectedId: string | null,
  receipts: Record<string, ChatReceipt[]>,
): ChatConversation[] {
  const teams = visibleConversations(items, 'case_providers');
  if (filter !== 'unread') return teams;
  return teams.filter((item) => item.id === selectedId || unreadWithReceipts(item, receipts) > 0);
}

/** Last two digits of the case number; empty when there is none. */
export function teamInitials(caseNumber: number | null): string {
  return caseNumber === null ? '' : String(caseNumber).slice(-2);
}

/** Participants other than me, by role: the screen names my own account apart. */
export function roleCounts(conversation: ChatConversation): Record<ChatParticipantRole, number> {
  const counts: Record<ChatParticipantRole, number> = { member: 0, staff: 0, agent: 0, bot: 0 };
  for (const { account, role } of conversation.participants) {
    if (account !== conversation.myAccount) counts[role] += 1;
  }
  return counts;
}

/** Confirmed message with the highest `seq`, wherever it is. */
export function previewOf(timeline: ChatTimelineEntry[] | undefined, preview: ChatMessage | undefined): ChatMessage | null {
  return (timeline ?? []).reduce<ChatMessage | null>(
    (last, entry) => (entry.seq !== null && entry.seq > (last?.seq ?? 0) ? entry : last),
    preview ?? null,
  );
}
