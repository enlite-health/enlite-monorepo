/**
 * POST /api/admin/chat/case-labels — case number and patient name of each chat conversation of the panel (spec 134). A read sent by POST
 * because 100 uuids do not fit well in a URL. The cell of the route opens the door; the name has its own; only the cases of
 * the actor's conversations are answered. Logs carry counts only.
 */
import type { Request, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { googleIdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import { actorEffectiveCountries } from '@modules/identity/application/resolveCountryScope';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger } from '@shared/logging';
import { CaseLabelChatUnavailableError, CaseLabelCountryScopeError, ReadCaseLabelsUseCase } from '../application/ReadCaseLabelsUseCase';
import { HttpChatOrders } from '../infrastructure/HttpChatOrders';
import { PgCaseLabelReader } from '../infrastructure/PgCaseLabelReader';
import { PgRosterReader } from '../infrastructure/PgRosterReader';
import { runChatPanelRead, type Refusal } from './runChatPanelRead';

export const caseLabelsBodySchema = z.object({ refs: z.array(z.string().uuid()).min(1).max(100) }).strict();

/** Composition root: the only place that ties the adapters to the use case. `null` = no chat-service in this environment. */
function buildReadCaseLabelsUseCase(): ReadCaseLabelsUseCase | null {
  const baseUrl = process.env.CHAT_SERVICE_URL;
  if (!baseUrl) return null;
  const pool: Pool = DatabaseConnection.getInstance().getPool();
  return new ReadCaseLabelsUseCase(
    new PgCaseLabelReader(pool),
    (uid) => actorEffectiveCountries(pool, uid),
    new PgRosterReader(pool),
    new HttpChatOrders({ baseUrl, idToken: googleIdTokenHeaders() }),
  );
}

export class ChatCaseLabelsController {
  private useCaseMemo?: ReadCaseLabelsUseCase | null;

  async read(req: Request, res: Response): Promise<void> {
    const options = {
      schema: caseLabelsBodySchema,
      source: 'ChatCaseLabelsController:read',
      refusals: [
        [CaseLabelCountryScopeError, 403, 'COUNTRY_SCOPE_REQUIRED'],
        [CaseLabelChatUnavailableError, 503, 'CHAT_UNAVAILABLE'],
      ] as Refusal[],
    };
    await runChatPanelRead(req, res, options, async ({ refs }, actorUid) => {
      const useCase = (this.useCaseMemo ??= buildReadCaseLabelsUseCase());
      if (!useCase) return void res.status(503).json({ success: false, code: 'CHAT_UNAVAILABLE' });
      const labels = await useCase.execute({ actorUid, refs, cells: req.permissionCells ?? null });
      logger.info({ msg: 'chat_case_labels_read', asked: refs.length, found: labels.length });
      res.status(200).json({ success: true, data: { labels } });
    });
  }
}
