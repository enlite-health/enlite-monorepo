/**
 * useWorkerSearch — acha a prestadora pelo nome para o "Ajuste sin fila" (spec 126 F10), no lugar de digitar o id. Quem interpreta o termo é o SERVIDOR
 * (`GET /api/admin/workers?search=`, célula `worker:read`): aqui só se repassa o texto. Menos de 2 letras = nada a perguntar. Mesmo molde do `useVacancyCaseSearch`.
 */
import { useCallback, useRef, useState } from 'react';
import { AdminWorkerListApiService } from '@infrastructure/http/AdminWorkerListApiService';

export type WorkerSearchStatus = 'idle' | 'loading' | 'ok' | 'error';
export interface WorkerOption { id: string; name: string }
const MIN_CHARS = 2;

export function useWorkerSearch(): { options: WorkerOption[]; status: WorkerSearchStatus; term: string; search: (text: string) => void } {
  const [options, setOptions] = useState<WorkerOption[]>([]);
  const [status, setStatus] = useState<WorkerSearchStatus>('idle');
  const [term, setTerm] = useState('');
  const latest = useRef('');
  const search = useCallback((text: string): void => {
    const q = text.trim();
    latest.current = q;
    if (q.length < MIN_CHARS) {
      setOptions([]);
      setTerm(q);
      setStatus('idle');
      return;
    }
    setStatus('loading');
    AdminWorkerListApiService.listWorkers({ search: q, limit: '20' })
      .then(({ data }) => {
        if (latest.current !== q) return; // resposta de uma tecla antiga
        setOptions((data as WorkerOption[]).map((w) => ({ id: w.id, name: w.name })));
        setTerm(q);
        setStatus('ok');
      })
      .catch(() => {
        if (latest.current !== q) return;
        setOptions([]);
        setTerm(q);
        setStatus('error');
      });
  }, []);
  return { options, status, term, search };
}
