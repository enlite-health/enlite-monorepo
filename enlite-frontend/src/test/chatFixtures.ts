import type { ChatConversation } from '@domain/entities/Chat';

/** Conversation factory shared by the chat tests; each suite fixes its own `lastActivityAt`. */
export const conversationAt =
  (lastActivityAt: string) =>
  (id: string, over: Partial<ChatConversation> = {}): ChatConversation => ({
    id,
    kind: 'case_providers',
    state: 'open',
    canWrite: true,
    externalRef: `ref-${id}`,
    ready: true,
    participants: [],
    lastActivityAt,
    lastSeq: 0,
    readSeq: 0,
    myAccount: 'me',
    ...over,
  });
