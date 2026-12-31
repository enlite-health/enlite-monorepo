/**
 * POST /api/admin/chat/case-labels — case number and patient name of each chat conversation of the panel (spec 134). A read sent by POST
 * because 100 uuids do not fit well in a URL. The cell of the route opens the door; the name has its own. Logs carry counts only.
 */
import type { Request, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AuthMiddleware } from '@modules/identity';
import { actorEffectiveCountries } from '@modules/identity/application/resolveCountryScope';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger, reportError, toSafeError } from '@shared/logging';
import { CaseLabelCountryScopeError, ReadCaseLabelsUseCase } from '../application/ReadCaseLabelsUseCase';
import { PgCaseLabelReader } from '../infrastructure/PgCaseLabelReader';

export const caseLabelsBodySchema = z.object({ refs: z.array(z.string().uuid()).min(1).max(100) }).strict();

/** Composition root: the only place that ties the adapter to the use case. */
function buildReadCaseLabelsUseCase(): ReadCaseLabelsUseCase {
  const pool: Pool = DatabaseConnection.getInstance().getPool();
  return new ReadCaseLabelsUseCase(new PgCaseLabelReader(pool), (uid) => actorEffectiveCountries(pool, uid));
}

export class ChatCaseLabelsController {
  private useCaseMemo?: ReadCaseLabelsUseCase;

  async read(req: Request, res: Response): Promise<void> {
    const body = caseLabelsBodySchema.safeParse(req.body);
    if (!body.success) return void res.status(400).json({ success: false, code: 'INVALID_BODY' });
    const actorUid = AuthMiddleware.getAuthContext(req)?.principal.id;
    if (!actorUid) return void res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
    try {
      const useCase = (this.useCaseMemo ??= buildReadCaseLabelsUseCase());
      const labels = await useCase.execute({ actorUid, refs: body.data.refs, cells: req.permissionCells ?? null });
      logger.info({ msg: 'chat_case_labels_read', asked: body.data.refs.length, found: labels.length });
      res.status(200).json({ success: true, data: { labels } });
    } catch (err: unknown) {
      if (err instanceof CaseLabelCountryScopeError) return void res.status(403).json({ success: false, code: 'COUNTRY_SCOPE_REQUIRED' });
      reportError(toSafeError(err), { source: 'ChatCaseLabelsController:read' });
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
}
