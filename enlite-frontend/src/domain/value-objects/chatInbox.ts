import type { ChatConversation, ChatConversationKind, ChatParticipantRole } from '../entities/Chat';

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
