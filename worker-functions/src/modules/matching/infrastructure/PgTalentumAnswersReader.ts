import type { Pool } from 'pg';
import type { TalentumAnswers, TalentumAnswersReader } from '../application/ports/PrescreeningAnswersPorts';

const LATEST = `
  SELECT id, status FROM talentum_prescreenings
   WHERE job_posting_id = $1 AND worker_id = ANY($2::uuid[])
   ORDER BY updated_at DESC, id LIMIT 1`;

// A Talentum não mandava a posição da pergunta: a ordem é a de chegada das respostas.
const ANSWERS = `
  SELECT q.id, q.question, r.answer
    FROM talentum_prescreening_responses r
    JOIN talentum_questions q ON q.id = r.question_id
   WHERE r.prescreening_id = $1 AND r.answer <> ''
   ORDER BY r.created_at, r.id`;

const WORKERS = `
  SELECT DISTINCT worker_id FROM talentum_prescreenings WHERE job_posting_id = $1 AND worker_id IS NOT NULL`;

const VERDICTS: ReadonlySet<string> = new Set(['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT']);

/** Leitura pura do histórico da Talentum. O pool é lazy: o router monta sem tocar no banco. */
export class PgTalentumAnswersReader implements TalentumAnswersReader {
  constructor(private readonly pool: () => Pool) {}

  async latestAnswers(jobPostingId: string, workerIds: string[]): Promise<TalentumAnswers | null> {
    const [found] = (await this.pool().query<{ id: string; status: string }>(LATEST, [jobPostingId, workerIds])).rows;
    if (!found) return null;
    const { rows } = await this.pool().query<{ id: string; question: string; answer: string }>(ANSWERS, [found.id]);
    return {
      verdict: VERDICTS.has(found.status) ? (found.status as TalentumAnswers['verdict']) : null,
      questions: rows.map((r, i) => ({ questionId: r.id, position: i + 1, text: r.question, answer: r.answer })),
    };
  }

  async workerIds(jobPostingId: string): Promise<string[]> {
    const res = await this.pool().query<{ worker_id: string }>(WORKERS, [jobPostingId]);
    return res.rows.map((r) => r.worker_id);
  }
}
