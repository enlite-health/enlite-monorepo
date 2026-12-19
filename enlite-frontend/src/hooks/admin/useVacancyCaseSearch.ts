/**
 * useVacancyCaseSearch — acha a vacante pelo código do caso (`616#01`, `EN1234#01`, `616`) para o "Crear evento" da lista
 * global de enquadres (spec 113). Quem interpreta o código é o SERVIDOR (`?case=`, igualdade exata): aqui só se repassa o
 * texto. Sem status: as dadas de baja também aparecem (`include_baja`), como decidido (D6). Só as vacantes que o usuário
 * pode ler voltam — é a mesma rota e o mesmo escopo da lista de vacantes. Esqueleto: `useServerSearch`.
 */
import { AdminVacancyListApiService } from '@infrastructure/http/AdminVacancyListApiService';
import { formatVacancyCase } from '@domain/value-objects/caseNumberFormat';
import type { EnquadreVacancyOption } from '@domain/entities/EnquadreEvent';
import { useServerSearch, type ServerSearchStatus, type UseServerSearchResult } from '../useServerSearch';

export type VacancyCaseSearchStatus = ServerSearchStatus;
export type UseVacancyCaseSearchResult = UseServerSearchResult<EnquadreVacancyOption>;

interface VacancyRow { id: string; caseNumber: number | null; caseOrdinal: number | null }

// Sem dígito não há número de caso: nada a perguntar ao servidor.
const isSearchable = (code: string): boolean => /\d/.test(code);
const fetchVacancies = async (code: string): Promise<EnquadreVacancyOption[]> => {
  const { data } = await AdminVacancyListApiService.listVacancies({ case: code, include_baja: 'true', limit: '20' });
  return (data as VacancyRow[]).map((v) => ({ id: v.id, label: formatVacancyCase(v.caseNumber, v.caseOrdinal) }));
};

export function useVacancyCaseSearch(): UseVacancyCaseSearchResult {
  return useServerSearch(fetchVacancies, isSearchable);
}
