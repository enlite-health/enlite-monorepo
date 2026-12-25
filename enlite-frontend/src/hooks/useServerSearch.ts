/**
 * useServerSearch — esqueleto único da busca "digita → o SERVIDOR interpreta → lista de opções" (useVacancyCaseSearch, useWorkerSearch).
 * Guarda o termo mais recente em `latest`: resposta de uma tecla antiga é descartada (senão a lista pisca com o resultado errado).
 * `isSearchable` falso = nada a perguntar ao servidor (volta a `idle`, sem opções).
 */
import { useCallback, useRef, useState } from 'react';

export type ServerSearchStatus = 'idle' | 'loading' | 'ok' | 'error';

export interface UseServerSearchResult<T> {
  options: T[];
  status: ServerSearchStatus;
  /** O termo a que `options` corresponde (o que o servidor respondeu). */
  term: string;
  search: (text: string) => void;
}

/** `fetcher` e `isSearchable` devem ter identidade estável (função de módulo): `search` depende deles. */
export function useServerSearch<T>(
  fetcher: (term: string) => Promise<T[]>,
  isSearchable: (term: string) => boolean,
): UseServerSearchResult<T> {
  const [options, setOptions] = useState<T[]>([]);
  const [status, setStatus] = useState<ServerSearchStatus>('idle');
  const [term, setTerm] = useState('');
  const latest = useRef('');

  const search = useCallback((text: string): void => {
    const q = text.trim();
    latest.current = q;
    if (!isSearchable(q)) {
      setOptions([]);
      setTerm(q);
      setStatus('idle');
      return;
    }
    setStatus('loading');
    fetcher(q)
      .then((rows) => {
        if (latest.current !== q) return; // resposta de uma tecla antiga
        setOptions(rows);
        setTerm(q);
        setStatus('ok');
      })
      .catch(() => {
        if (latest.current !== q) return;
        setOptions([]);
        setTerm(q);
        setStatus('error');
      });
  }, [fetcher, isSearchable]);

  return { options, status, term, search };
}
