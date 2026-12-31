/**
 * POST /api/admin/chat/participants — who is who in one conversation of the panel (spec 134). The cell of the route only
 * opens the door; each name stays behind the cell of the screen that shows it. Logs carry counts only.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
import { googleIdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import { AuthMiddleware } from '@modules/identity';
import { actorEffectiveCountries } from '@modules/identity/application/resolveCountryScope';
import { emitirTrilhaDeContato } from '@shared/audit/contactAccessFromRequest';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger, reportError, toSafeError } from '@shared/logging';
import { KMSEncryptionService } from '@shared/security/KMSEncryptionService';
import {
  ReadConversationRosterUseCase, RosterConversationNotFoundError, RosterNotParticipantError, RosterRefMismatchError,
} from '../application/ReadConversationRosterUseCase';
import { HttpChatOrders } from '../infrastructure/HttpChatOrders';
import { PgCaseLabelReader } from '../infrastructure/PgCaseLabelReader';
import { PgRosterReader } from '../infrastructure/PgRosterReader';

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

export class ChatRosterController {
  private useCaseMemo?: ReadConversationRosterUseCase | null;

  async read(req: Request, res: Response): Promise<void> {
    const body = rosterBodySchema.safeParse(req.body);
    if (!body.success) return void res.status(400).json({ success: false, code: 'INVALID_BODY' });
    const actorUid = AuthMiddleware.getAuthContext(req)?.principal.id;
    if (!actorUid) return void res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
    try {
      const useCase = (this.useCaseMemo ??= buildReadConversationRosterUseCase());
      if (!useCase) return void res.status(503).json({ success: false, code: 'CHAT_UNAVAILABLE' });
      const roster = await useCase.execute({
        ...body.data,
        actorUid,
        cells: req.permissionCells ?? null,
        onContactNamed: (workerIds) => emitirTrilhaDeContato(req, workerIds),
      });
      logger.info({ msg: 'chat_roster_read', participants: roster.participants.length });
      res.status(200).json({ success: true, data: roster });
    } catch (err: unknown) {
      if (err instanceof RosterNotParticipantError) return void res.status(403).json({ success: false, code: 'NOT_PARTICIPANT' });
      if (err instanceof RosterRefMismatchError) return void res.status(403).json({ success: false, code: 'REF_MISMATCH' });
      if (err instanceof RosterConversationNotFoundError) return void res.status(404).json({ success: false, code: 'CONVERSATION_NOT_FOUND' });
      reportError(toSafeError(err), { source: 'ChatRosterController:read' });
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
}
