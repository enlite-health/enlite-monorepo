import { Request, Response } from 'express';
import { selfUid } from '@shared/http/selfUid';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { reportError, toSafeError } from '@shared/logging';
import { GetMyOpenPrescreening } from '../../application/GetMyOpenPrescreening';

/** Questionário aberto da PRÓPRIA prestadora (spec 120). Identidade só pelo token; sem lógica de negócio aqui. */
export class MyOpenPrescreeningController {
  constructor(private readonly open = new GetMyOpenPrescreening(DatabaseConnection.getInstance().getPool())) {}

  async getMine(req: Request, res: Response): Promise<void> {
    const uid = selfUid(req);
    if (!uid) { res.status(401).json({ success: false, error: 'Unauthorized' }); return; }
    try {
      const body = await this.open.execute(uid);
      res.status(200).json(body);
    } catch (error) {
      reportError(toSafeError(error), { source: 'MyOpenPrescreeningController:getMine' });
      res.status(500).json({ success: false, error: 'Internal error' });
    }
  }
}
