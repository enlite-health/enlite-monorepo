/**
 * POST /api/admin/chat/participants — who is who in one conversation of the panel (spec 134). The cell of the route only
 * opens the door; each name stays behind the cell of the screen that shows it. Logs carry counts only.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
import { googleIdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import { actorEffectiveCountries } from '@modules/identity/application/resolveCountryScope';
import { emitirTrilhaDeContato } from '@shared/audit/contactAccessFromRequest';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger } from '@shared/logging';
import { KMSEncryptionService } from '@shared/security/KMSEncryptionService';
import {
  ReadConversationRosterUseCase, RosterConversationNotFoundError, RosterNotParticipantError, RosterRefMismatchError,
} from '../application/ReadConversationRosterUseCase';
import { HttpChatOrders } from '../infrastructure/HttpChatOrders';
import { PgCaseLabelReader } from '../infrastructure/PgCaseLabelReader';
import { PgRosterReader } from '../infrastructure/PgRosterReader';
import { runChatPanelRead, type Refusal } from './runChatPanelRead';

export const rosterBodySchema = z.object({ conversationId: z.string().uuid(), ref: z.string().uuid() }).strict();

/** Composition root: the only place that ties the adapters to the use case. `null` = no chat-service in this environment. */
function buildReadConversationRosterUseCase(): ReadConversationRosterUseCase | null {
  const baseUrl = process.env.CHAT_SERVICE_URL;
  if (!baseUrl) return null;
  const pool = DatabaseConnection.getInstance().getPool();
  return new ReadConversationRosterUseCase(
    new PgRosterReader(pool),
    new PgCaseLabelReader(pool),
    new HttpChatOrders({ baseUrl, idToken: googleIdTokenHeaders() }),
    (uid) => actorEffectiveCountries(pool, uid),
    new KMSEncryptionService(),
  );
}

const ROSTER_REFUSALS: Refusal[] = [
  [RosterNotParticipantError, 403, 'NOT_PARTICIPANT'],
  [RosterRefMismatchError, 403, 'REF_MISMATCH'],
  [RosterConversationNotFoundError, 404, 'CONVERSATION_NOT_FOUND'],
];

export class ChatRosterController {
  private useCaseMemo?: ReadConversationRosterUseCase | null;

  async read(req: Request, res: Response): Promise<void> {
    const options = { schema: rosterBodySchema, source: 'ChatRosterController:read', refusals: ROSTER_REFUSALS };
    await runChatPanelRead(req, res, options, async (body, actorUid) => {
      const useCase = (this.useCaseMemo ??= buildReadConversationRosterUseCase());
      if (!useCase) return void res.status(503).json({ success: false, code: 'CHAT_UNAVAILABLE' });
      const roster = await useCase.execute({
        ...body,
        actorUid,
        cells: req.permissionCells ?? null,
        onContactNamed: (workerIds) => emitirTrilhaDeContato(req, workerIds),
      });
      logger.info({ msg: 'chat_roster_read', participants: roster.participants.length });
      res.status(200).json({ success: true, data: roster });
    });
  }
}
