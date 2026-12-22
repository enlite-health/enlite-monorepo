import { useEffect, useState } from 'react';
import type { WorkerJobsByRadius } from '@domain/entities/WorkerJobByRadius';
import { WorkerJobsByRadiusApiService, WorkerJobsByRadiusError } from '@infrastructure/http/WorkerJobsByRadiusApiService';

export type WorkerJobsByRadiusState =
  /** Sem usuário (desabilitado): a home segue como sempre. */
  | { status: 'idle' }
  | { status: 'loading' }
  /** Cadastro completo: mapa + vagas do raio. `data.center` existe. */
  | { status: 'ok'; data: WorkerJobsByRadius & { center: { lat: number; lng: number } } }
  | { status: 'inactive' }
  | { status: 'error' };

/** Uma chamada (`radius_km=100&view=home`) quando `enabled`; o slider filtra no cliente (096 DD-3). `attempt` sobe a cada
 *  "Reintentar": refaz a chamada e volta a 'loading'. */
export function useWorkerJobsByRadius(enabled: boolean, attempt = 0): WorkerJobsByRadiusState {
  const [state, setState] = useState<WorkerJobsByRadiusState>({ status: 'loading' });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setState({ status: 'loading' });
    WorkerJobsByRadiusApiService.getHome()
      .then((data) => {
        if (cancelled) return;
        if (data.missing.length > 0 || !data.center) {
          // Quem decide "cadastro completo" é o servidor (missingFields); a rota discordar é falha, não um segundo portão.
          console.error('worker jobs by radius: home view not usable (missing or no center)');
          setState({ status: 'error' });
        } else {
          setState({ status: 'ok', data: { ...data, center: data.center } });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // 409 NO_SERVICE_AREA só existe na rota SEM `view`; aqui cai em erro como qualquer outro.
        if (err instanceof WorkerJobsByRadiusError && err.code === 'ACCOUNT_INACTIVE') setState({ status: 'inactive' });
        else setState({ status: 'error' });
      });
    return () => { cancelled = true; };
  }, [enabled, attempt]);

  return enabled ? state : { status: 'idle' };
}
