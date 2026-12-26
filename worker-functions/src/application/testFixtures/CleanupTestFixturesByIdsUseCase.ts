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
 * Efeitos FORA do Postgres (ids confirmados is_test + sem alocação, antes da transação):
 *   - GCS: objetos `workers/<id>/` do worker (porta `WorkerObjectsPort`). Falha = o worker NÃO é
 *     apagado (linhas ficam de ponteiro para nova tentativa) e volta em `remaining`;
 *   - Talentum: vaga com `talentum_project_id` é despublicada (porta `TalentumUnpublishPort`) antes
 *     do DELETE; falha = a vaga NÃO é apagada (o ponteiro precisa existir) e volta em `remaining`.
 * `domain_events` (sem FK) cujo payload aponta para um id efetivamente apagado somem na transação.
 *
 * Fusão de contas: o rastro (`worker_merge_audit` + snapshot) dos workers de teste sai junto com eles. Se a fusão envolve um worker
 * REAL, ou a conta absorvida ficou fora do pedido, nada dela é apagado e o id volta em `remaining` (ver testWorkerMergeTrail.ts).
 *
 * `patients` NÃO entra: a purga de paciente is_test já existe e é blindada
 * (`DELETE /api/admin/patients/:id`, PatientTestFixtureService — GCS, agenda, vagas).
 *
 * Transação: tudo ou nada; `remaining` é lido DENTRO dela, depois dos DELETEs.
 */

import type { Pool, PoolClient } from 'pg';
import { logger, reportError } from '@shared/logging';
import { safeStorageErrorFields } from '../../modules/case/infrastructure/safeStorageErrorFields';
import { LUZ_PRUEBA_SINTETICA_AUTH_UID } from '../../modules/agentes/domain/LuzPruebaSintetica';
import { deleteTestEntityDomainEvents } from '../../modules/notification/infrastructure/deleteTestEntityDomainEvents';
import {
  TEST_WORKER_IDS,
  TEST_JOB_IDS,
  JOB_POSTINGS_DELETE_SQL,
  WORKERS_DELETE_SQL,
  buildChildDeletes,
  type CleanupTestFixturesDeletedCounts,
} from './CleanupTestFixturesUseCase';
import { deleteTestMergeTrail, withoutMergeHold } from '../../modules/worker/infrastructure/testWorkerMergeTrail';

const log = logger.child({ source: 'CleanupTestFixturesByIdsUseCase' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CleanupIds {
  jobPostings?: string[];
  workers?: string[];
}

/** Apaga TODOS os objetos de storage do worker; devolve quantos. Falha propaga. */
export interface WorkerObjectsPort {
  deleteAllObjects(workerId: string): Promise<number>;
}

/**
 * Apaga o projeto da vaga na Talentum pelo id do PROJETO (404 = já não existe = sucesso). Falha propaga.
 * Pelo projeto e não pela vaga: a vaga de teste costuma já estar soft-deleted (deleted_at) e o "despublicar"
 * por vaga responde 404 nesse caso — ficaria presa em `remaining` para sempre.
 */
export interface TalentumUnpublishPort {
  unpublish(jobPostingId: string, talentumProjectId: string): Promise<void>;
}

export type CleanupByIdsDeletedCounts = CleanupTestFixturesDeletedCounts & {
  domain_events: number;
  gcs_objects: number;
  worker_merge_audit: number;
  worker_merge_snapshots: number;
};

export interface CleanupByIdsResult {
  deleted: CleanupByIdsDeletedCounts;
  /** Ids pedidos que AINDA existem depois dos DELETEs (real, protegido por alocação, ou conta-base). */
  remaining: { jobPostings: string[]; workers: string[] };
}

const normalizeIds = (ids: string[] = []): string[] => {
  for (const id of ids) if (!UUID_RE.test(id)) throw new Error('CleanupTestFixturesByIds: id não é UUID');
  return ids.map((id) => id.toLowerCase());
};

const quote = (ids: string[]): string[] => ids.map((id) => `'${id}'`);

/** `AND <col> IN (...)`; lista vazia = nada casa (nunca "tudo"). */
const only = (col: string, quoted: string[]) => (quoted.length ? `AND ${col} IN (${quoted.join(', ')})` : 'AND false');

export class CleanupTestFixturesByIdsUseCase {
  constructor(
    private readonly pool: Pool,
    private readonly workerObjects: WorkerObjectsPort,
    private readonly talentum: TalentumUnpublishPort,
  ) {}

  async execute(ids: CleanupIds): Promise<CleanupByIdsResult> {
    const workers = normalizeIds(ids.workers);
    const jobs = normalizeIds(ids.jobPostings);
    // `requested*` lê `remaining`; `delete*` é o que de fato pode ser apagado (sem os bloqueados por efeito externo).
    const requestedWorkerScope = only('w.id', quote(workers));
    const requestedJobScope = only('jp.id', quote(jobs));

    const client: PoolClient = await this.pool.connect();
    try {
      // Pré-passo FORA da transação: efeito externo irreversível só para id que o DELETE vai de fato apagar.
      const eligibleWorkers = workers.length
        ? (await client.query(`${TEST_WORKER_IDS} ${requestedWorkerScope} AND w.auth_uid <> $1`, [LUZ_PRUEBA_SINTETICA_AUTH_UID]))
            .rows.map((r) => r.id as string)
        : [];
      const deletableWorkers = await withoutMergeHold(client, eligibleWorkers);
      const talentumJobs = jobs.length
        ? (
            await client.query(
              `SELECT t.id, t.talentum_project_id FROM job_postings t
               WHERE t.talentum_project_id IS NOT NULL AND t.id IN (${TEST_JOB_IDS} ${requestedJobScope})`,
            )
          ).rows.map((r) => ({ id: r.id as string, projectId: r.talentum_project_id as string }))
        : [];

      let gcsObjects = 0;
      const blockedWorkers = new Set<string>();
      for (const id of deletableWorkers) {
        try {
          gcsObjects += await this.workerObjects.deleteAllObjects(id);
        } catch (err) {
          blockedWorkers.add(id);
          log.error({ msg: 'test_fixtures_cleanup_gcs_failed', workerId: id, ...safeStorageErrorFields(err) });
        }
      }
      const blockedJobs = new Set<string>();
      for (const { id, projectId } of talentumJobs) {
        try {
          await this.talentum.unpublish(id, projectId);
        } catch (err) {
          blockedJobs.add(id);
          log.error({
            msg: 'test_fixtures_cleanup_talentum_unpublish_failed',
            jobPostingId: id,
            status: (err as { statusCode?: number } | null)?.statusCode,
            name: err instanceof Error ? err.name : typeof err,
          });
        }
      }

      // De novo: um worker preso por falha de storage prende também o sobrevivente que o absorveu.
      const finalWorkers = await withoutMergeHold(client, deletableWorkers.filter((id) => !blockedWorkers.has(id)));
      const held = new Set(eligibleWorkers.filter((id) => !finalWorkers.includes(id)));
      const workerIds = workers.filter((id) => !held.has(id));
      const jobIds = jobs.filter((id) => !blockedJobs.has(id));
      const workerScope = only('w.id', quote(workerIds));
      const jobScope = only('jp.id', quote(jobIds));

      await client.query('BEGIN');

      const deleted = {} as CleanupByIdsDeletedCounts;
      for (const { key, sql } of buildChildDeletes(`${TEST_WORKER_IDS} ${workerScope}`, `${TEST_JOB_IDS} ${jobScope}`)) {
        deleted[key] = (await client.query(sql)).rowCount ?? 0;
      }

      // Sem FK: o evento só some se alguém apagar. Só ids elegíveis (is_test, sem alocação) e não bloqueados.
      const eventJobs = (
        jobs.length ? (await client.query(`${TEST_JOB_IDS} ${jobScope}`)).rows.map((r) => r.id as string) : []
      );
      deleted.domain_events = await deleteTestEntityDomainEvents(client, finalWorkers, eventJobs);
      deleted.gcs_objects = gcsObjects;
      Object.assign(deleted, await deleteTestMergeTrail(client, finalWorkers));

      deleted.job_postings = (await client.query(`${JOB_POSTINGS_DELETE_SQL} ${jobScope}`)).rowCount ?? 0;
      deleted.workers =
        (await client.query(`${WORKERS_DELETE_SQL} ${workerScope}`, [LUZ_PRUEBA_SINTETICA_AUTH_UID])).rowCount ?? 0;

      const remaining = {
        jobPostings: jobs.length
          ? (await client.query(`SELECT jp.id FROM job_postings jp WHERE true ${requestedJobScope}`)).rows.map(
              (r) => r.id as string,
            )
          : [],
        workers: workers.length
          ? (await client.query(`SELECT w.id FROM workers w WHERE true ${requestedWorkerScope}`)).rows.map(
              (r) => r.id as string,
            )
          : [],
      };

      await client.query('COMMIT');

      log.info({
        msg: 'test_fixtures_cleanup_by_ids_done',
        ...deleted,
        blocked_workers_storage: blockedWorkers.size,
        held_workers: held.size,
        blocked_job_postings_talentum: blockedJobs.size,
        remaining_job_postings: remaining.jobPostings.length,
        remaining_workers: remaining.workers.length,
      });
      return { deleted, remaining };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: 'CleanupTestFixturesByIdsUseCase:execute' });
      throw e;
    } finally {
      client.release();
    }
  }
}
