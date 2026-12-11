/**
 * AdminTestFixturesController.test.ts
 *
 * Teste unitário do controller (fino). Mocka DatabaseConnection, logging e o
 * use case — cobre o caminho feliz (200 + payload) e erro (500 + reportError).
 */

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue({}),
    }),
  },
}));

jest.mock('@shared/logging', () => ({
  logger: { child: jest.fn().mockReturnValue({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }) },
  reportError: jest.fn(),
}));

jest.mock('../../../../application/testFixtures/CleanupTestFixturesUseCase');
jest.mock('../../../../application/testFixtures/CleanupTestFixturesByIdsUseCase');
jest.mock('../../../../modules/worker/infrastructure/GCSStorageService');
jest.mock('../../../../modules/matching/application/deleteVacancyTalentumProject', () => ({
  deleteVacancyTalentumProject: jest.fn(async () => ({ status: 'OK' })),
}));

import type { Request, Response } from 'express';
import { AdminTestFixturesController } from '../AdminTestFixturesController';
import { CleanupTestFixturesUseCase } from '../../../../application/testFixtures/CleanupTestFixturesUseCase';
import { CleanupTestFixturesByIdsUseCase } from '../../../../application/testFixtures/CleanupTestFixturesByIdsUseCase';
import { GCSStorageService } from '../../../../modules/worker/infrastructure/GCSStorageService';
import { deleteVacancyTalentumProject } from '../../../../modules/matching/application/deleteVacancyTalentumProject';
import { reportError } from '@shared/logging';

function makeRes(): jest.Mocked<Pick<Response, 'status' | 'json'>> {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res as unknown as jest.Mocked<Pick<Response, 'status' | 'json'>>;
}

function makeReq(body: unknown = {}): Request {
  return { params: {}, query: {}, body, user: {} } as unknown as Request;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('AdminTestFixturesController', () => {
  describe('POST /cleanup', () => {
    it('200 + retorna { success: true, data: { deleted } } no caminho feliz', async () => {
      const deleted = {
        messaging_outbox: 2,
        worker_job_applications: 2,
        encuadres: 1,
        worker_service_areas: 1,
        worker_documents: 0,
        worker_availability: 0,
        worker_blocked_applications: 1,
        job_postings: 1,
        workers: 1,
      };
      (CleanupTestFixturesUseCase.prototype.execute as jest.Mock).mockResolvedValue({ deleted });

      const controller = new AdminTestFixturesController();
      const req = makeReq();
      const res = makeRes();

      await controller.cleanup(req, res as unknown as Response);

      expect(res.json).toHaveBeenCalledWith({ success: true, data: { deleted } });
      expect(res.status).not.toHaveBeenCalled();
    });

    it('500 + reportError quando o use case lança', async () => {
      const err = new Error('db offline');
      (CleanupTestFixturesUseCase.prototype.execute as jest.Mock).mockRejectedValue(err);

      const controller = new AdminTestFixturesController();
      const req = makeReq();
      const res = makeRes();

      await controller.cleanup(req, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Erro interno' });
      expect(reportError).toHaveBeenCalledWith(err, { source: 'AdminTestFixturesController:cleanup' });
    });
  });

  describe('POST /cleanup com { ids } (teardown por id do e2e-prod)', () => {
    const W = '11111111-1111-4111-8111-111111111111';
    const J = '33333333-3333-4333-8333-333333333333';

    it('com ids: chama SÓ o use case por id (nunca a faxina global) e devolve deleted + remaining', async () => {
      const payload = { deleted: { workers: 1 }, remaining: { jobPostings: [], workers: [] } };
      (CleanupTestFixturesByIdsUseCase.prototype.execute as jest.Mock).mockResolvedValue(payload);
      const res = makeRes();

      await new AdminTestFixturesController().cleanup(
        makeReq({ ids: { workers: [W], jobPostings: [J] } }),
        res as unknown as Response,
      );

      expect(CleanupTestFixturesByIdsUseCase.prototype.execute).toHaveBeenCalledWith({ workers: [W], jobPostings: [J] });
      expect(CleanupTestFixturesUseCase.prototype.execute).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ success: true, data: payload });
    });

    it('liga as portas reais: GCS do worker e exclusão do projeto Talentum pelo id do projeto (efeitos fora do banco)', async () => {
      (CleanupTestFixturesByIdsUseCase.prototype.execute as jest.Mock).mockResolvedValue({});
      await new AdminTestFixturesController().cleanup(
        makeReq({ ids: { workers: [W], jobPostings: [J] } }),
        makeRes() as unknown as Response,
      );

      const [, workerObjects, talentum] = (CleanupTestFixturesByIdsUseCase as unknown as jest.Mock).mock.calls.at(-1)!;
      await workerObjects.deleteAllObjects(W);
      await talentum.unpublish(J, 'proj-1');
      expect(GCSStorageService.prototype.deleteAllWorkerObjects).toHaveBeenCalledWith(W);
      expect(deleteVacancyTalentumProject).toHaveBeenCalledWith({ vacancyId: J, projectId: 'proj-1' });
    });

    it('exclusão na Talentum que não volta OK LANÇA (a vaga fica em remaining, nunca some calada)', async () => {
      (CleanupTestFixturesByIdsUseCase.prototype.execute as jest.Mock).mockResolvedValue({});
      (deleteVacancyTalentumProject as jest.Mock).mockResolvedValueOnce({ status: 'FAILED', message: 'x' });
      await new AdminTestFixturesController().cleanup(makeReq({ ids: { jobPostings: [J] } }), makeRes() as unknown as Response);

      const [, , talentum] = (CleanupTestFixturesByIdsUseCase as unknown as jest.Mock).mock.calls.at(-1)!;
      await expect(talentum.unpublish(J, 'proj-1')).rejects.toThrow('talentum delete FAILED');
    });

    it.each([
      ['id que não é uuid', { ids: { workers: ['nao-e-uuid'] } }],
      ['patients (purga é por DELETE /patients/:id)', { ids: { patients: [W] } }],
      ['ids que não é objeto', { ids: 'tudo' }],
    ])('400 e NADA é apagado: %s', async (_nome, body) => {
      const res = makeRes();

      await new AdminTestFixturesController().cleanup(makeReq(body), res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(CleanupTestFixturesByIdsUseCase.prototype.execute).not.toHaveBeenCalled();
      expect(CleanupTestFixturesUseCase.prototype.execute).not.toHaveBeenCalled();
    });

    it('500 + reportError quando o use case por id lança', async () => {
      (CleanupTestFixturesByIdsUseCase.prototype.execute as jest.Mock).mockRejectedValue(new Error('fk'));
      const res = makeRes();

      await new AdminTestFixturesController().cleanup(makeReq({ ids: { workers: [W] } }), res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(reportError).toHaveBeenCalled();
    });
  });
});
