import type { Pool } from 'pg';

/**
 * Spec 120: "pode postular" (`can_apply`, apply 200, elegibilidade `APPLICABLE`) exige o RECIBO da carga do questionário
 * (`prescreening_questionnaire_load`). Vaga semeada por SQL não passa pela carga (LoadJobPostingQuestionnaireUseCase), então o
 * seed que quer uma vaga "publicada e postulável" grava o recibo AQUI — um lugar só, em vez de repetir o INSERT em cada spec.
 *
 * ORDEM: chame DEPOIS de inserir/atualizar `job_posting_prescreening_questions` da vaga — o trigger 613 apaga o recibo a cada escrita nelas
 * (a edição invalida o recibo). Idempotente. A vaga apagada leva o recibo junto (ON DELETE CASCADE).
 */
export async function gravarReciboDeCarga(pool: Pool, jobPostingId: string | string[]): Promise<void> {
  const ids = Array.isArray(jobPostingId) ? jobPostingId : [jobPostingId];
  await pool.query(
    `INSERT INTO prescreening_questionnaire_load (job_posting_id) SELECT unnest($1::uuid[]) ON CONFLICT (job_posting_id) DO NOTHING`,
    [ids],
  );
}
