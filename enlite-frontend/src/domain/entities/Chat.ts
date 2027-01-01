/** Staff chat of the panel (spec 134). Pure data: no framework, no network. Dates are ISO strings. */
export type ChatConversationKind = 'case_family' | 'case_payer' | 'case_providers' | 'support_agent' | 'support_luz';

export type ChatParticipantRole = 'member' | 'staff' | 'agent' | 'bot';

export interface ChatParticipant {
  account: string;
  role: ChatParticipantRole;
}

export interface ChatConversation {
  id: string;
  kind: ChatConversationKind;
  state: 'open' | 'closed';
  canWrite: boolean;
  externalRef: string | null;
  /** The conversation already has a topic in the engine. */
  ready: boolean;
  participants: ChatParticipant[];
  lastActivityAt: string | null;
  lastSeq: number;
  readSeq: number;
  myAccount: string;
}

export interface ChatMessage {
  seq: number;
  account: string;
  sentAt: string;
  clientId: string | null;
  /** `null` = unavailable (it could not be opened). */
  text: string | null;
}

/** Written here and not yet confirmed by the engine. `failed` = refused, waits for a manual retry. */
export interface PendingChatMessage {
  seq: null;
  account: string;
  sentAt: string;
  clientId: string;
  text: string;
  status: 'pending' | 'failed';
}

export type ChatTimelineEntry = ChatMessage | PendingChatMessage;

export interface ChatReceipt {
  account: string;
  kind: 'received' | 'read';
  seq: number;
}

export type ChatDelivery = 'sent' | 'received' | 'read';

export interface CaseLabel {
  ref: string;
  caseNumber: number | null;
}
