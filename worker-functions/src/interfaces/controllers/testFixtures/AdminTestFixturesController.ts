/**
 * AdminTestFixturesController
 *
 * Controller fino para o teardown de dado is_test (workers + job_postings +
 * filhos). Sem lógica de negócio — toda lógica vive em
 * src/application/testFixtures/CleanupTestFixturesUseCase.ts.
 *
 * Endpoints:
 *   POST /api/admin/test-fixtures/cleanup
 *     - sem `ids` no corpo: faxina global de todo is_test (comportamento histórico);
 *     - com `{ ids: { jobPostings?, workers? } }`: apaga SÓ esses ids (e2e-prod), devolve `remaining`;
 *       também apaga os objetos GCS do worker e despublica da Talentum a vaga publicada (falha = fica em `remaining`).
 */

import type { Request, Response } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger, reportError } from '@shared/logging';
import { CleanupTestFixturesUseCase } from '../../../application/testFixtures/CleanupTestFixturesUseCase';
import { CleanupTestFixturesByIdsUseCase } from '../../../application/testFixtures/CleanupTestFixturesByIdsUseCase';
import { GCSStorageService } from '../../../modules/worker/infrastructure/GCSStorageService';
import { deleteVacancyTalentumProject } from '../../../modules/matching/application/deleteVacancyTalentumProject';

const log = logger.child({ source: 'AdminTestFixturesController' });

// strict: `patients` (ou qualquer chave desconhecida) é 400, nunca ignorado em silêncio — paciente se purga por DELETE /patients/:id.
const ByIdsBodySchema = z.object({
  ids: z
    .object({
      jobPostings: z.array(z.string().uuid()).max(500).optional(),
      workers: z.array(z.string().uuid()).max(500).optional(),
    })
    .strict(),
});

export class AdminTestFixturesController {
  private readonly pool: Pool;

  constructor() {
    this.pool = DatabaseConnection.getInstance().getPool();
  }

  // POST /api/admin/test-fixtures/cleanup
  async cleanup(req: Request, res: Response): Promise<void> {
    try {
      if (req.body && typeof req.body === 'object' && 'ids' in req.body) {
        const parsed = ByIdsBodySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ success: false, error: 'ids inválido: esperado { jobPostings?: uuid[], workers?: uuid[] }' });
          return;
        }
        const byIds = await new CleanupTestFixturesByIdsUseCase(
          this.pool,
          { deleteAllObjects: (workerId) => new GCSStorageService().deleteAllWorkerObjects(workerId) },
          {
            unpublish: async (vacancyId, projectId) => {
              const r = await deleteVacancyTalentumProject({ vacancyId, projectId });
              if (r.status !== 'OK') throw new Error(`talentum delete ${r.status}`);
            },
          },
        ).execute(parsed.data.ids);
        log.info({ msg: 'admin_test_fixtures_cleanup_by_ids_via_endpoint', ...byIds.deleted });
        res.json({ success: true, data: byIds });
        return;
      }

      const useCase = new CleanupTestFixturesUseCase(this.pool);
      const result = await useCase.execute();

      log.info({ msg: 'admin_test_fixtures_cleanup_via_endpoint', ...result.deleted });
      res.json({ success: true, data: result });
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: 'AdminTestFixturesController:cleanup' });
      res.status(500).json({ success: false, error: 'Erro interno' });
    }
  }
}
