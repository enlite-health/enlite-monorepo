/**
 * PublishVacancyUseCase — publica a vaga SEM a Talentum (spec 120, T904a).
 *
 * 404 se não existe · 400 se não tem perguntas · gera a descrição (Gemini) se faltar.
 * Já publicada (is_draft=false): idempotente — não regrava nada, só roda `onPublished` de novo (recarrega o questionário) e devolve 200, como na `main`.
 * Na MESMA transação: is_draft=false + published_at=NOW() + evento `vacancy.created` (R01) + auditoria DRAFT_CHANGED (SAVEPOINT) + marca de pausa (SAVEPOINT).
 * Depois do COMMIT: `onPublished` (pausa, short link, carga do questionário); QuestionnaireLoadFailedError sobe (502 na borda).
 */
import { Pool } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { TalentumDescriptionService } from '../infrastructure/TalentumDescriptionService';
import { JobPostingAuditRepository, type AuditActorType } from '../../matching/infrastructure/JobPostingAuditRepository';
import { QuestionnaireLoadFailedError, type VacancyPublishedPort } from '../ports/VacancyPublishedPort';
import { reportError } from '@shared/logging';

export interface AuditActor {
  actorUserId: string | null;
  actorType: AuditActorType;
  actorLabel: string;
  traceId?: string | null;
}

export class PublishError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'PublishError';
  }
}

export class PublishVacancyUseCase {
  private db: Pool;
  private auditRepo: JobPostingAuditRepository;

  constructor(private readonly afterPublish?: VacancyPublishedPort) {
    this.db = DatabaseConnection.getInstance().getPool();
    this.auditRepo = new JobPostingAuditRepository();
  }

  async publish(input: { jobPostingId: string }, actor?: AuditActor): Promise<{ jobPostingId: string }> {
    const { jobPostingId } = input;
    const jp = await this.db.query(
      `SELECT id, talentum_description, is_draft FROM job_postings WHERE id = $1 AND deleted_at IS NULL`,
      [jobPostingId],
    );
    if (jp.rows.length === 0) throw new PublishError(404, `Vacancy ${jobPostingId} not found`);
    const vacancy = jp.rows[0] as { talentum_description: string | null; is_draft: boolean };
    const questions = await this.db.query(
      `SELECT id FROM job_posting_prescreening_questions WHERE job_posting_id = $1 LIMIT 1`,
      [jobPostingId],
    );
    if (questions.rows.length === 0) {
      throw new PublishError(400, 'No prescreening questions configured for this vacancy');
    }

    if (!vacancy.is_draft) return this.runAfterPublish(jobPostingId, []);

    if (!vacancy.talentum_description) {
      await new TalentumDescriptionService().generateDescription(jobPostingId, actor);
    }

    let pausedIds: string[] = [];
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const published = await client.query(
        `UPDATE job_postings SET is_draft = false, published_at = NOW(), updated_at = NOW() WHERE id = $1 AND is_draft = true`,
        [jobPostingId],
      );
      // Só a 1ª publicação (rascunho → no ar) abre a Régua R01: mesmo evento e mesmo INSERT do POST /vacancies. `rowCount` 0 = outra publicação ganhou a corrida.
      // Na mesma transação de propósito: sem o evento a vaga não convida ninguém, então a publicação falha junta (segue rascunho, o admin tenta de novo).
      if (published.rowCount) {
        await client.query(
          `INSERT INTO domain_events (event, payload, trace_id) VALUES ('vacancy.created', $1::jsonb, $2)`,
          [JSON.stringify({ jobPostingId }), actor?.traceId ?? null],
        );
      }
      // Auditoria best-effort via SAVEPOINT: falha dela não desfaz o UPDATE.
      if (actor) {
        await this.auditRepo.logEventSafe(client, {
          jobPostingId,
          eventType: 'DRAFT_CHANGED',
          fieldName: 'is_draft',
          changes: { before: true, after: false },
          actorUserId: actor.actorUserId,
          actorType: actor.actorType,
          actorLabel: actor.actorLabel,
          traceId: actor.traceId ?? null,
        });
      }
      // Paciente já pausado → a vaga nasce PENDING_PAUSE na mesma transação; falha aqui é reportada e o publish segue.
      if (this.afterPublish) {
        await client.query('SAVEPOINT publish_pause_mark');
        try {
          pausedIds = await this.afterPublish.markPauseInTx(client, jobPostingId);
          await client.query('RELEASE SAVEPOINT publish_pause_mark');
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT publish_pause_mark');
          reportError(err instanceof Error ? err : new Error(String(err)), { source: 'PublishVacancyUseCase:markPause', jobPostingId });
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    return this.runAfterPublish(jobPostingId, pausedIds);
  }

  private async runAfterPublish(jobPostingId: string, pausedIds: string[]): Promise<{ jobPostingId: string }> {
    try {
      await this.afterPublish?.onPublished(jobPostingId, pausedIds);
    } catch (err) {
      if (err instanceof QuestionnaireLoadFailedError) throw err;
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'PublishVacancyUseCase:afterPublish', jobPostingId });
    }
    return { jobPostingId };
  }
}
