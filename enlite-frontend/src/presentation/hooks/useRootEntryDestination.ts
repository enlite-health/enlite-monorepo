import { useEffect, useState } from 'react';
import { useWorkerApi } from '@presentation/hooks/useWorkerApi';
import { WorkerOpenPrescreeningApiService } from '@infrastructure/http/WorkerOpenPrescreeningApiService';
import { consumeRootEntry, isRootEntryPending } from '@infrastructure/navigation/rootEntry';
import { resolveRootEntryDestination } from '@application/use-cases/resolveRootEntryDestination';
import { destinationFor } from '@presentation/utils/incompleteFieldDestinations';

export type RootEntryState = { status: 'checking' } | { status: 'done'; to: string | null };

/**
 * Decide, UMA vez por entrada, se a raiz `/` leva a prestadora a outro lugar (spec 120). Fora da entrada (navegação
 * interna para `/`) nasce `done` sem destino: nenhuma chamada, nenhum piscar. A marca só é consumida quando a decisão
 * termina (StrictMode monta duas vezes: o primeiro efeito é cancelado e o segundo ainda vê a entrada).
 */
export function useRootEntryDestination(): RootEntryState {
  const { getProgress } = useWorkerApi();
  const [state, setState] = useState<RootEntryState>(() => (isRootEntryPending() ? { status: 'checking' } : { status: 'done', to: null }));

  useEffect(() => {
    if (!isRootEntryPending()) return;
    let cancelled = false;
    resolveRootEntryDestination({
      getMissingFields: async () => (await getProgress()).missingFields ?? null,
      getOpenJobPostingId: () => WorkerOpenPrescreeningApiService.getOpenJobPostingId(),
      isDocumentToken: (token) => destinationFor(token).tab === 'documents',
    }).then((to) => {
      if (cancelled) return;
      consumeRootEntry();
      setState({ status: 'done', to });
    });
    return () => { cancelled = true; };
  }, [getProgress]);

  return state;
}
