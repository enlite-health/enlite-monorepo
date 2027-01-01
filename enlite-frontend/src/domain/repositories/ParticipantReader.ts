/** Port of the panel to the names behind a conversation: chat-service holds none. Kept in memory only. */
import type { ChatParticipantRole } from '../entities/Chat';

export interface RosterShift {
  /** 0 = Sunday. */
  weekdays: number[];
  /** `HH:mm`. */
  start: string;
  end: string;
}

export interface RosterParticipant {
  /** Engine account; `null` = no account to join with. */
  account: string | null;
  role: ChatParticipantRole;
  /** `null` with `redacted: false` = the record has no name. */
  name: string | null;
  redacted: boolean;
  shifts: RosterShift[];
}

export interface Roster {
  /** `null` = no patient file this person may open. */
  patientId: string | null;
  participants: RosterParticipant[];
}

export interface ParticipantReader {
  /** `ref` is the `externalRef` of the conversation. */
  read(conversationId: string, ref: string): Promise<Roster>;
}
