import { VACANCY_CASE_NUMBER_SQL } from '@shared/sql/vacancyCaseNumberSql';
import { parseEnquadreSearch } from '../domain/enquadreListQuery';

// Como a vaga aparece no app: `CASO EN1405-7019` / `EN1405-7019` (caso + número da vacante).
const CASE_AND_VACANCY = /^(?:CASO\s+)?(?:EN\s*)?(\d+)\s*-\s*(\d+)$/i;

/**
 * Filtro EXATO pelo código do caso da vaga (spec 113): `616#01`, `EN1234#01`, `616`. Mesmo parser da lista de enquadres
 * (um dono só do formato) e o MESMO número do caso que a lista exibe (o do paciente). Igualdade, nunca `ILIKE`: `616` não
 * acha `1616`. Texto sem número de caso não vira "sem filtro" — vira `FALSE` (0 linhas), para a busca nunca devolver tudo.
 *
 * Número da vacante: `EN1405-7019` filtra o caso E o número da vacante, e o número solto (`7019`) casa o caso OU o número
 * da vacante — sem isso a operação não achava a vaga pelo número que vê no app.
 */
export function vacancyCaseFilterSql(caseCode: string, firstParam: number): { sql: string; params: number[] } {
  const full = CASE_AND_VACANCY.exec(caseCode.trim());
  if (full) {
    return {
      sql: ` AND ${VACANCY_CASE_NUMBER_SQL} = $${firstParam} AND jp.vacancy_number = $${firstParam + 1}`,
      params: [Number(full[1]), Number(full[2])],
    };
  }
  const { digits, ordinal } = parseEnquadreSearch(caseCode);
  if (!digits) return { sql: ' AND FALSE', params: [] };
  if (ordinal === undefined) {
    return {
      sql: ` AND (${VACANCY_CASE_NUMBER_SQL} = $${firstParam} OR jp.vacancy_number = $${firstParam})`,
      params: [Number(digits)],
    };
  }
  return {
    sql: ` AND ${VACANCY_CASE_NUMBER_SQL} = $${firstParam} AND jp.case_ordinal = $${firstParam + 1}`,
    params: [Number(digits), ordinal],
  };
}
