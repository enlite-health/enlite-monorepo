/**
 * useVacancyCaseSearch — acha a vacante pelo código do caso (`616#01`, `EN1234#01`, `616`) para o "Crear evento" da lista
 * global de enquadres (spec 113). Quem interpreta o código é o SERVIDOR (`?case=`, igualdade exata): aqui só se repassa o
 * texto. Sem status: as dadas de baja também aparecem (`include_baja`), como decidido (D6). Só as vacantes que o usuário
 * pode ler voltam — é a mesma rota e o mesmo escopo da lista de vacantes.
 */
import { useCallback, useRef, useState } from 'react';
import { AdminVacancyListApiService } from '@infrastructure/http/AdminVacancyListApiService';
import { formatVacancyCase } from '@domain/value-objects/caseNumberFormat';
import type { EnquadreVacancyOption } from '@domain/entities/EnquadreEvent';

export type VacancyCaseSearchStatus = 'idle' | 'loading' | 'ok' | 'error';

export interface UseVacancyCaseSearchResult {
  options: EnquadreVacancyOption[];
  status: VacancyCaseSearchStatus;
  /** O termo a que `options` corresponde (o que o servidor respondeu). */
  term: string;
  search: (text: string) => void;
}

interface VacancyRow { id: string; caseNumber: number | null; caseOrdinal: number | null }

export function useVacancyCaseSearch(): UseVacancyCaseSearchResult {
  const [options, setOptions] = useState<EnquadreVacancyOption[]>([]);
  const [status, setStatus] = useState<VacancyCaseSearchStatus>('idle');
  const [term, setTerm] = useState('');
  const latest = useRef('');

  const search = useCallback((text: string): void => {
    const code = text.trim();
    latest.current = code;
    // Sem dígito não há número de caso: nada a perguntar ao servidor.
    if (!/\d/.test(code)) {
      setOptions([]);
      setTerm(code);
      setStatus('idle');
      return;
    }
    setStatus('loading');
    AdminVacancyListApiService.listVacancies({ case: code, include_baja: 'true', limit: '20' })
      .then(({ data }) => {
        if (latest.current !== code) return; // resposta de uma tecla antiga
        setOptions((data as VacancyRow[]).map((v) => ({ id: v.id, label: formatVacancyCase(v.caseNumber, v.caseOrdinal) })));
        setTerm(code);
        setStatus('ok');
      })
      .catch(() => {
        if (latest.current !== code) return;
        setOptions([]);
        setTerm(code);
        setStatus('error');
      });
  }, []);

  return { options, status, term, search };
}
