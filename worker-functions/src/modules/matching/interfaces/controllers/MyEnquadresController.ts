import { Request, Response } from 'express';
import { selfUid } from '@shared/http/selfUid';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { reportError, toSafeError } from '@shared/logging';
import { ListMyEnquadres, RespondToEnquadre } from '../../application/MyEnquadresUseCases';

const STATUS = { INVALID_RESPONSE: 400, ENQUADRE_NOT_FOUND: 404, ENQUADRE_NOT_OPEN: 409, ENQUADRE_STARTED: 409 } as const;

/**
 * MyEnquadresController — convocatórias do PRÓPRIO prestador (spec 119). Identidade só pelo token; o corpo da
 * requisição nunca é logado. Sem lógica de negócio: a regra de recusa vive no use case.
 */
export class MyEnquadresController {
  constructor(
    private readonly list = new ListMyEnquadres(DatabaseConnection.getInstance().getPool()),
    private readonly respondTo = new RespondToEnquadre(DatabaseConnection.getInstance().getPool()),
  ) {}

  async listMine(req: Request, res: Response): Promise<void> {
    const uid = selfUid(req);
    if (!uid) { res.status(401).json({ success: false, error: 'Unauthorized' }); return; }
    try {
      res.status(200).json(await this.list.execute(uid));
    } catch (error) {
      reportError(toSafeError(error), { source: 'MyEnquadresController:listMine' });
      res.status(500).json({ success: false, error: 'Internal error' });
    }
  }

  async respond(req: Request, res: Response): Promise<void> {
    const uid = selfUid(req);
    if (!uid) { res.status(401).json({ success: false, error: 'Unauthorized' }); return; }
    try {
      const result = await this.respondTo.execute(uid, req.params.eventId, req.body?.response);
      if (result.ok) { res.status(200).json(result.item); return; }
      res.status(STATUS[result.code]).json({ success: false, error: result.code, code: result.code });
    } catch (error) {
      reportError(toSafeError(error), { source: 'MyEnquadresController:respond' });
      res.status(500).json({ success: false, error: 'Internal error' });
    }
  }
}
