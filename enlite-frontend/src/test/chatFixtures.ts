import type { ChatConversation, ChatMessage } from '@domain/entities/Chat';
import type { RosterParticipant } from '@domain/repositories/ParticipantReader';

/** Conversation factory shared by the chat tests; each suite fixes its own `lastActivityAt`. */
export const conversationAt =
  (lastActivityAt: string | null) =>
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

export const messageAt =
  (sentAt: string) =>
  (seq: number, account: string, text: string | null): ChatMessage => ({ seq, account, sentAt, clientId: null, text });

export const rosterPerson = (over: Partial<RosterParticipant> = {}): RosterParticipant => ({
  account: null,
  role: 'member',
  name: null,
  redacted: false,
  shifts: [],
  ...over,
});
