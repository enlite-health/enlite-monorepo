/**
 * UpdateTalentumDescriptionUseCase
 *
 * Persiste uma descrição EDITADA MANUALMENTE em job_postings.talentum_description
 * (a descrição da vitrine pública) e audita. Não chama a Talentum: a integração
 * foi desligada (spec 120); `propagated` é sempre false e fica só por contrato
 * da rota PUT talentum-description.
 *
 * Difere de TalentumDescriptionService.generateDescription: aqui o texto vem do
 * OPERADOR (não do Gemini). Não regenera nada.
 *
 * Auditoria best-effort via logEventSafe (SAVEPOINT): falha do INSERT de auditoria
 * não derruba o UPDATE.
 */

import { Pool } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import {
  JobPostingAuditRepository,
  type AuditActorType,
} from '../../matching/infrastructure/JobPostingAuditRepository';

// ─────────────────────────────────────────────────────────────────
// Input / Output types
// ─────────────────────────────────────────────────────────────────

interface UpdateDescriptionInput {
  jobPostingId: string;
  description: string;
}

interface UpdateDescriptionOutput {
  description: string;
  /** Sempre false: nada é enviado à Talentum (integração desligada). */
  propagated: false;
}

export interface AuditActor {
  actorUserId: string | null;
  actorType: AuditActorType;
  actorLabel: string;
  traceId?: string | null;
}

// ─────────────────────────────────────────────────────────────────
// Use case
// ─────────────────────────────────────────────────────────────────

export class UpdateTalentumDescriptionUseCase {
  private db: Pool;
  private auditRepo: JobPostingAuditRepository;

  constructor() {
    this.db = DatabaseConnection.getInstance().getPool();
    this.auditRepo = new JobPostingAuditRepository();
  }

  async execute(
    input: UpdateDescriptionInput,
    actor?: AuditActor,
  ): Promise<UpdateDescriptionOutput> {
    const { jobPostingId } = input;
    const description = (input.description ?? '').trim();
    if (!description) {
      throw new UpdateDescriptionError(400, 'Description must not be empty');
    }

    // 1. Load vacancy + validate
    const jpResult = await this.db.query(
      `SELECT id, talentum_description
       FROM job_postings WHERE id = $1 AND deleted_at IS NULL`,
      [jobPostingId],
    );
    if (jpResult.rows.length === 0) {
      throw new UpdateDescriptionError(404, `Vacancy ${jobPostingId} not found`);
    }
    const vacancy = jpResult.rows[0] as {
      talentum_description: string | null;
    };
    const before = vacancy.talentum_description;

    // 2. Persiste local + auditoria UPDATED (transação)
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE job_postings SET talentum_description = $1, updated_at = NOW() WHERE id = $2`,
        [description, jobPostingId],
      );
      if (actor) {
        await this.auditRepo.logEventSafe(client, {
          jobPostingId,
          eventType: 'UPDATED',
          fieldName: 'talentum_description',
          changes: { before, after: description },
          actorUserId: actor.actorUserId,
          actorType: actor.actorType,
          actorLabel: actor.actorLabel,
          traceId: actor.traceId ?? null,
        });
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    console.log(
      `[UpdateTalentumDesc] Description saved for job_posting ${jobPostingId} (propagated=false)`,
    );
    return { description, propagated: false };
  }
}

// ─────────────────────────────────────────────────────────────────
// Custom error with HTTP status
// ─────────────────────────────────────────────────────────────────

export class UpdateDescriptionError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'UpdateDescriptionError';
  }
}
