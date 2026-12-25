/**
 * useWorkerSearch — acha a prestadora pelo nome para o "Ajuste sin fila" (spec 126 F10), no lugar de digitar o id. Quem interpreta o termo é o SERVIDOR
 * (`GET /api/admin/workers?search=`, célula `worker:read`): aqui só se repassa o texto. Menos de 2 letras = nada a perguntar. Esqueleto: `useServerSearch`.
 */
import { AdminWorkerListApiService } from '@infrastructure/http/AdminWorkerListApiService';
import { useServerSearch, type ServerSearchStatus, type UseServerSearchResult } from '@hooks/useServerSearch';

export type WorkerSearchStatus = ServerSearchStatus;
export interface WorkerOption { id: string; name: string }
const MIN_CHARS = 2;

const isSearchable = (q: string): boolean => q.length >= MIN_CHARS;
const fetchWorkers = async (q: string): Promise<WorkerOption[]> => {
  const { data } = await AdminWorkerListApiService.listWorkers({ search: q, limit: '20' });
  return (data as WorkerOption[]).map((w) => ({ id: w.id, name: w.name }));
};

export function useWorkerSearch(): UseServerSearchResult<WorkerOption> {
  return useServerSearch(fetchWorkers, isSearchable);
}
