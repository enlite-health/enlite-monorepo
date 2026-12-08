/**
 * WorkerDeduplicationService
 *
 * Fusão atômica de dois cadastros de worker (`mergeWorkers`), em transação PostgreSQL.
 * A rotina automática por LLM (Groq) e `POST /analytics/dedup/run` saíram (D923): hoje só há
 * fusão manual/decidida por humano. Quem chama `mergeWorkers` decide o canônico e os dados.
 */

import { Pool, PoolClient } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { KMSEncryptionService } from '@shared/security/KMSEncryptionService';
import { BlindIndexService } from '@shared/security/BlindIndexService';

// ─── Service ──────────────────────────────────────────────────────────────

export class WorkerDeduplicationService {
  private pool: Pool;
  private encryptionService: KMSEncryptionService;
  private blindIndexService: BlindIndexService;

  constructor() {
    this.pool = DatabaseConnection.getInstance().getPool();
    this.encryptionService = new KMSEncryptionService();
    this.blindIndexService = new BlindIndexService();
  }

  // ── Merge atômico ─────────────────────────────────────────────────────────

  async mergeWorkers(
    canonicalId: string,
    duplicateId: string,
    resolvedData: {
      phone: string | null;
      email: string;
      firstName: string | null;
      lastName: string | null;
      cuit: string | null;
    },
  ): Promise<void> {
    const [encryptedFirstName, encryptedLastName, nameBidxBuffers] = await Promise.all([
      resolvedData.firstName ? this.encryptionService.encrypt(resolvedData.firstName) : Promise.resolve(null),
      resolvedData.lastName  ? this.encryptionService.encrypt(resolvedData.lastName)  : Promise.resolve(null),
      this.blindIndexService.generateNameTrigramBidx(resolvedData.firstName, resolvedData.lastName),
    ]);
    const nameBidxLiteral = this.blindIndexService.serializeForPg(nameBidxBuffers);

    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Atualiza canônico com dados mesclados (deliberado — não COALESCE para nome/bidx)
      await client.query(
        `UPDATE workers SET
           phone                = COALESCE($2, phone),
           email                = COALESCE($3, email),
           first_name_encrypted = COALESCE($4, first_name_encrypted),
           last_name_encrypted  = COALESCE($5, last_name_encrypted),
           cuit                 = COALESCE($6, cuit),
           name_trgm_bidx       = $8::bytea[],
           data_sources = ARRAY(
             SELECT DISTINCT unnest(
               array_cat(
                 COALESCE(data_sources, '{}'),
                 (SELECT COALESCE(data_sources, '{}') FROM workers WHERE id = $7)
               )
             )
           ),
           updated_at = NOW()
         WHERE id = $1`,
        [canonicalId, resolvedData.phone, resolvedData.email,
         encryptedFirstName, encryptedLastName, resolvedData.cuit,
         duplicateId, nameBidxLiteral],
      );

      // 2a. Re-linka encuadres
      await client.query(
        'UPDATE encuadres SET worker_id = $1 WHERE worker_id = $2',
        [canonicalId, duplicateId],
      );

      // 2b. Re-linka worker_job_applications (ignora conflitos de unique)
      // F7.c (ADR-004): application_status removido do SELECT e INSERT.
      await client.query(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source)
         SELECT $1, job_posting_id, application_funnel_stage, source
         FROM worker_job_applications WHERE worker_id = $2
         ON CONFLICT (worker_id, job_posting_id) DO NOTHING`,
        [canonicalId, duplicateId],
      );
      await client.query(
        'DELETE FROM worker_job_applications WHERE worker_id = $1',
        [duplicateId],
      );

      // 2c. Re-linka blacklist (ignora conflitos de unique worker_id+reason)
      await client.query(
        `INSERT INTO blacklist (worker_id, worker_raw_name, worker_raw_phone, reason, reason_encrypted, detail, detail_encrypted, registered_by, can_take_eventual)
         SELECT $1, worker_raw_name, worker_raw_phone, reason, reason_encrypted, detail, detail_encrypted, registered_by, can_take_eventual
         FROM blacklist WHERE worker_id = $2
         ON CONFLICT (worker_id, reason) WHERE worker_id IS NOT NULL DO NOTHING`,
        [canonicalId, duplicateId],
      );
      await client.query(
        'DELETE FROM blacklist WHERE worker_id = $1',
        [duplicateId],
      );

      // 3. Marca duplicado como mesclado
      await client.query(
        `UPDATE workers SET merged_into_id = $1, updated_at = NOW() WHERE id = $2`,
        [canonicalId, duplicateId],
      );

      // 4. Une as PESSOAS (iam) por ponteiro, na mesma transação. Este caminho não tem
      //    worker_merge_audit: auditId NULL = merge sem undo possível.
      await client.query(
        `SELECT iam.merge_person(a.auth_uid, s.auth_uid, NULL)
           FROM workers a, workers s
          WHERE a.id = $1 AND s.id = $2`,
        [duplicateId, canonicalId],
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
