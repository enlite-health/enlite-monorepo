/** Leitura das perguntas do NOSSO banco no formato do Talentum (único mapeador: publish, sync e edição de descrição). */
import type { Pool } from 'pg';
import type { TalentumQuestion } from '../domain/ITalentumApiClient';
import { normalizePrescreeningResponseType } from '@shared/utils/normalizePrescreeningResponseType';

export interface PrescreeningQuestionRow {
  question: string;
  response_type: unknown;
  desired_response: string;
  weight: number;
  required: boolean;
  analyzed: boolean;
  early_stoppage: boolean;
}

/** Linha crua do SELECT único (`selectPrescreeningQuestionRows`): a lista da Talentum e a da tela leem daqui. */
export interface PrescreeningQuestionDbRow extends PrescreeningQuestionRow {
  id: string;
  question_order: number;
  low_anchor: string | null;
}

export function rowToTalentumQuestion(row: PrescreeningQuestionRow): TalentumQuestion {
  return {
    question: row.question,
    type: 'text' as const,
    // Ticket 86ajfm80t: envia o formato configurado (respeita só-texto
    // deliberado); default seguro ['text','audio'] quando o dado é nulo/vazio.
    responseType: normalizePrescreeningResponseType(row.response_type),
    desiredResponse: row.desired_response,
    weight: row.weight,
    required: row.required,
    analyzed: row.analyzed,
    earlyStoppage: row.early_stoppage,
  };
}

export async function selectPrescreeningQuestionRows(
  db: Pick<Pool, 'query'>,
  jobPostingId: string,
): Promise<PrescreeningQuestionDbRow[]> {
  const result = await db.query(
    `SELECT id, question, response_type, desired_response, weight,
            required, analyzed, early_stoppage, question_order, low_anchor
     FROM job_posting_prescreening_questions
     WHERE job_posting_id = $1
     ORDER BY question_order ASC`,
    [jobPostingId],
  );
  return result.rows;
}

/** Forma da tela (GET da configuração e releitura do PUT): NULL da âncora vira `null`. */
export function rowToConfigQuestion(row: PrescreeningQuestionDbRow) {
  return {
    id: row.id,
    question: row.question,
    responseType: row.response_type,
    desiredResponse: row.desired_response,
    weight: row.weight,
    required: row.required,
    analyzed: row.analyzed,
    earlyStoppage: row.early_stoppage,
    questionOrder: row.question_order,
    lowAnchor: row.low_anchor ?? null,
  };
}

export async function loadLocalPrescreeningQuestions(
  db: Pick<Pool, 'query'>,
  jobPostingId: string,
): Promise<TalentumQuestion[]> {
  return (await selectPrescreeningQuestionRows(db, jobPostingId)).map(rowToTalentumQuestion);
}

/** Leitor PRÓPRIO da cópia enviada ao prescreening-service: a Talentum nunca passa por aqui (D-22). */
export async function loadQuestionnaireCopyRows(
  db: Pick<Pool, 'query'>,
  jobPostingId: string,
): Promise<Array<TalentumQuestion & { lowAnchor: string | null }>> {
  return (await selectPrescreeningQuestionRows(db, jobPostingId)).map((r) => ({ ...rowToTalentumQuestion(r), lowAnchor: r.low_anchor ?? null }));
}
