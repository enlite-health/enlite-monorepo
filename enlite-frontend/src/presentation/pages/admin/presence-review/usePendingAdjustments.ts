import { useEffect, useState } from 'react';
import { AdminPresenceReviewApiService, type PendingAdjustment, type PendingAdjustmentsPage } from '@infrastructure/http/AdminPresenceReviewApiService';
import { isForbidden } from './presenceReviewErrors';

export type Carga = 'loading' | 'ready' | 'error' | 'forbidden';

export interface PendingAdjustmentsState {
  items: PendingAdjustment[];
  countries: string[];
  carga: Carga;
  country: string;
  setCountry: (c: string) => void;
  /** Relê a lista do attendance (read-back depois de decidir ou lançar). */
  reler: () => void;
}

/**
 * A lista de ajustes pendentes (spec 126 §7.4) mora na PÁGINA: a aba mostra a contagem antes de abrir. Só lê com `enabled` (= `presence_time:decide`);
 * a API também responde 403 sem a célula.
 */
export function usePendingAdjustments(enabled: boolean, recarga: number): PendingAdjustmentsState {
  const [page, setPage] = useState<PendingAdjustmentsPage>({ country: '', countries: [], items: [] });
  const [country, setCountry] = useState('');
  const [carga, setCarga] = useState<Carga>('loading');
  const [relido, setRelido] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let vivo = true;
    setCarga('loading');
    AdminPresenceReviewApiService.getPendingAdjustments(country || undefined)
      .then((p) => {
        if (!vivo) return;
        setPage(p);
        setCarga('ready');
      })
      .catch((err) => vivo && setCarga(isForbidden(err) ? 'forbidden' : 'error'));
    return () => {
      vivo = false;
    };
  }, [enabled, country, recarga, relido]);

  return { items: page.items, countries: page.countries, carga, country, setCountry, reler: () => setRelido((n) => n + 1) };
}
