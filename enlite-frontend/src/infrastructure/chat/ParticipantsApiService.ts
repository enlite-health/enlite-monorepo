/** `POST /api/admin/chat/participants` (worker-functions): who is who in one conversation. */
import type { ParticipantReader, Roster } from '@domain/repositories/ParticipantReader';
import { postAdminChat } from './CaseLabelsApiService';

export class ParticipantsApiService implements ParticipantReader {
  read(conversationId: string, ref: string): Promise<Roster> {
    return postAdminChat<Roster>('participants', { conversationId, ref });
  }
}
