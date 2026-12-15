/**
 * Leitor de "esta vaga pode receber candidatura?" — semaforo-da-vaga F4 (I4). A decisão NÃO é daqui: vem do dono de publicável
 * (`vagaPublicavelSql`, `domain/vacancyPublication.ts`), com a opção `incluirTeste` (a vaga de teste existe para ser exercida de
 * ponta a ponta em produção: página pública e candidatura a servem; feed, raio e Luz não).
 *
 * Spec 120 (DF-6/DF-7): "pode postular" = publicável E com recibo de carga das perguntas no serviço
 * (`prescreening_questionnaire_load`). Sem recibo = `NO_QUESTIONNAIRE`. O recibo substitui o antigo critério `talentum_whatsapp_url`.
 */
import type { Pool } from 'pg';
import { vagaPublicavelSql } from '../domain/vacancyPublication';
import { questionnaireLoadedSql, vacancyApplicableSql } from '../domain/vacancyApplicable';
import { DE_BAJA_STATUS } from '../domain/VacancyBajaPolicy';

export type VacancyApplicability = 'APPLICABLE' | 'DE_BAJA' | 'NOT_PUBLISHABLE' | 'NO_QUESTIONNAIRE';

export { questionnaireLoadedSql, vacancyApplicableSql };

/**
 * Mapeamento DF-6 por consumidor (a tabela vive aqui):
 *  feed/página/Luz → `can_apply` só em APPLICABLE (via `vacancyApplicableSql`);
 *  apply → NO_QUESTIONNAIRE responde como NOT_PUBLISHABLE (`VACANCY_NOT_PUBLISHABLE`, sem código novo);
 *  elegibilidade ao serviço → NO_QUESTIONNAIRE = `accepts:true, reason:'COPY_NOT_LOADED'` (o serviço recusa sessão NOVA).
 */
export type EligibilityVacancyReason = Exclude<VacancyApplicability, 'NO_QUESTIONNAIRE'> | 'COPY_NOT_LOADED';

export function toEligibilityVacancy(a: VacancyApplicability): { accepts: boolean; reason: EligibilityVacancyReason } {
  if (a === 'NO_QUESTIONNAIRE') return { accepts: true, reason: 'COPY_NOT_LOADED' };
  return { accepts: a === 'APPLICABLE', reason: a };
}

export function toApplyApplicability(a: VacancyApplicability): Exclude<VacancyApplicability, 'NO_QUESTIONNAIRE'> {
  return a === 'NO_QUESTIONNAIRE' ? 'NOT_PUBLISHABLE' : a;
}

/** Sem linha (inexistente) = `NOT_PUBLISHABLE`: nada que o dono publique. `DE_BAJA` segue distinto (código estável da spec 084). */
export async function readVacancyApplicability(db: Pick<Pool, 'query'>, jobPostingId: string): Promise<VacancyApplicability> {
  const res = await db.query<{ status: string | null; publicavel: boolean; carregada: boolean }>(
    `SELECT jp.status, ${vagaPublicavelSql('jp', 'p', { incluirTeste: true })} AS publicavel, ${questionnaireLoadedSql('jp')} AS carregada
       FROM job_postings jp
       LEFT JOIN patients p ON p.id = jp.patient_id
      WHERE jp.id = $1`,
    [jobPostingId],
  );
  const row = res?.rows?.[0];
  if (!row) return 'NOT_PUBLISHABLE';
  if (row.status === DE_BAJA_STATUS) return 'DE_BAJA';
  if (row.publicavel !== true) return 'NOT_PUBLISHABLE';
  return row.carregada === true ? 'APPLICABLE' : 'NO_QUESTIONNAIRE';
}
