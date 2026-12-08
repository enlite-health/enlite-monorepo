import { VACANCY_CASE_NUMBER_SQL } from '@shared/sql/vacancyCaseNumberSql';
import { parseEnquadreSearch } from '../domain/enquadreListQuery';

/**
 * Filtro EXATO pelo código do caso da vaga (spec 113): `616#01`, `EN1234#01`, `616`. Mesmo parser da lista de enquadres
 * (um dono só do formato) e o MESMO número do caso que a lista exibe (o do paciente). Igualdade, nunca `ILIKE`: `616` não
 * acha `1616`. Texto sem número de caso não vira "sem filtro" — vira `FALSE` (0 linhas), para a busca nunca devolver tudo.
 */
export function vacancyCaseFilterSql(caseCode: string, firstParam: number): { sql: string; params: number[] } {
  const { digits, ordinal } = parseEnquadreSearch(caseCode);
  if (!digits) return { sql: ' AND FALSE', params: [] };
  let sql = ` AND ${VACANCY_CASE_NUMBER_SQL} = $${firstParam}`;
  const params = [Number(digits)];
  if (ordinal !== undefined) {
    sql += ` AND jp.case_ordinal = $${firstParam + 1}`;
    params.push(ordinal);
  }
  return { sql, params };
}
