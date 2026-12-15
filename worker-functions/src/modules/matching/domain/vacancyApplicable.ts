/** Fragmento SQL único de `can_apply` (spec 120, DF-6): vive no domain para a application usá-lo sem importar infrastructure. */
import { vagaPublicavelSql } from './vacancyPublication';

/** Recibo de carga existe para a vaga (único dono do critério "perguntas carregadas no serviço"). */
export function questionnaireLoadedSql(jp = 'jp'): string {
  return `EXISTS (SELECT 1 FROM prescreening_questionnaire_load pql WHERE pql.job_posting_id = ${jp}.id)`;
}

/** Fragmento único de `can_apply` (feed, página, Luz): publicável pelo dono + recibo. Mesmos args de `vagaPublicavelSql`. */
export function vacancyApplicableSql(jp = 'jp', p = 'p', opts: Parameters<typeof vagaPublicavelSql>[2] = { incluirTeste: true }): string {
  return `(${vagaPublicavelSql(jp, p, opts)} AND ${questionnaireLoadedSql(jp)})`;
}
