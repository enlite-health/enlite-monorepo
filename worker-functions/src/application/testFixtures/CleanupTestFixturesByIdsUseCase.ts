/**
 * CleanupTestFixturesByIdsUseCase
 *
 * Teardown POR ID do e2e-prod: apaga SÓ os workers/job_postings cujos ids a execução
 * registrou — nunca "tudo que é is_test" (a faxina global derrubava fixture de terceiros,
 * ex.: a fixture manual da spec 114, e dava 500 por uma FK de um worker real).
 *
 * Reusa, sem cópia, os mesmos DELETEs e a mesma blindagem do CleanupTestFixturesUseCase:
 * cada SQL continua com `is_test = true` + as guardas de alocação/conta-base, e ganha só
 * o filtro `id IN (<uuids>)`. Id de linha real nunca é apagado (o `is_test = true` barra),
 * e aparece em `remaining` — quem chama trata `remaining` não vazio como falha.
 *
 * Os ids são UUIDs validados aqui (mesmo com o controller já validando) e entram como
 * literal, como o BASE_ACCOUNTS_SQL do use case global: formato fechado, sem injeção.
 *
 * `patients` NÃO entra: a purga de paciente is_test já existe e é blindada
 * (`DELETE /api/admin/patients/:id`, PatientTestFixtureService — GCS, agenda, vagas).
 *
 * Transação: tudo ou nada; `remaining` é lido DENTRO dela, depois dos DELETEs.
 */

import type { Pool, PoolClient } from 'pg';
import { logger, reportError } from '@shared/logging';
import { LUZ_PRUEBA_SINTETICA_AUTH_UID } from '../../modules/agentes/domain/LuzPruebaSintetica';
import {
  TEST_WORKER_IDS,
  TEST_JOB_IDS,
  JOB_POSTINGS_DELETE_SQL,
  WORKERS_DELETE_SQL,
  buildChildDeletes,
  type CleanupTestFixturesDeletedCounts,
} from './CleanupTestFixturesUseCase';

const log = logger.child({ source: 'CleanupTestFixturesByIdsUseCase' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CleanupIds {
  jobPostings?: string[];
  workers?: string[];
}

export interface CleanupByIdsResult {
  deleted: CleanupTestFixturesDeletedCounts;
  /** Ids pedidos que AINDA existem depois dos DELETEs (real, protegido por alocação, ou conta-base). */
  remaining: { jobPostings: string[]; workers: string[] };
}

const uuidList = (ids: string[] = []): string[] => {
  for (const id of ids) if (!UUID_RE.test(id)) throw new Error('CleanupTestFixturesByIds: id não é UUID');
  return ids.map((id) => `'${id.toLowerCase()}'`);
};

/** `AND <col> IN (...)`; lista vazia = nada casa (nunca "tudo"). */
const only = (col: string, quoted: string[]) => (quoted.length ? `AND ${col} IN (${quoted.join(', ')})` : 'AND false');

export class CleanupTestFixturesByIdsUseCase {
  constructor(private readonly pool: Pool) {}

  async execute(ids: CleanupIds): Promise<CleanupByIdsResult> {
    const workers = uuidList(ids.workers);
    const jobs = uuidList(ids.jobPostings);
    const workerScope = only('w.id', workers);
    const jobScope = only('jp.id', jobs);

    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const deleted = {} as CleanupTestFixturesDeletedCounts;
      for (const { key, sql } of buildChildDeletes(`${TEST_WORKER_IDS} ${workerScope}`, `${TEST_JOB_IDS} ${jobScope}`)) {
        deleted[key] = (await client.query(sql)).rowCount ?? 0;
      }

      deleted.job_postings = (await client.query(`${JOB_POSTINGS_DELETE_SQL} ${jobScope}`)).rowCount ?? 0;
      deleted.workers =
        (await client.query(`${WORKERS_DELETE_SQL} ${workerScope}`, [LUZ_PRUEBA_SINTETICA_AUTH_UID])).rowCount ?? 0;

      const remaining = {
        jobPostings: jobs.length
          ? (await client.query(`SELECT jp.id FROM job_postings jp WHERE true ${jobScope}`)).rows.map((r) => r.id as string)
          : [],
        workers: workers.length
          ? (await client.query(`SELECT w.id FROM workers w WHERE true ${workerScope}`)).rows.map((r) => r.id as string)
          : [],
      };

      await client.query('COMMIT');

      log.info({
        msg: 'test_fixtures_cleanup_by_ids_done',
        ...deleted,
        remaining_job_postings: remaining.jobPostings.length,
        remaining_workers: remaining.workers.length,
      });
      return { deleted, remaining };
    } catch (err) {
      await client.query('ROLLBACK');
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: 'CleanupTestFixturesByIdsUseCase:execute' });
      throw e;
    } finally {
      client.release();
    }
  }
}
