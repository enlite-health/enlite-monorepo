import type { DomainEventHandler } from '../DomainEventProcessor';
import type { OpenNextPrescreeningUseCase } from '@modules/regua/application/OpenNextPrescreeningUseCase';
import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';

export type ReguaRegistrationCompletedHandlerDeps = {
  handle: Pick<HandleReguaEventUseCase, 'execute'>;
  next: Pick<OpenNextPrescreeningUseCase, 'execute'>;
};

/**
 * Handler de `worker.registration_completed` (spec 123 DF-17, SUP-37): o cadastro completo fecha a Régua 02 do AT
 * (STOPPED_BY_EVENT) e abre UMA Régua 03, a da próxima vaga em que ele se postulou e ainda
 * deve a pré-seleção (spec 137; convite, aprovado ou rejeitado não recebem "falta poco"). Fecha ANTES de abrir: a R03 lê "R02 aberta" para decidir a
 * variante do P-L3. Idempotente: sem R02 aberta o evento é no-op; R03 já aberta devolve `opened:false`. Só ids; nada de PII.
 */
export function createReguaRegistrationCompletedHandler(deps: ReguaRegistrationCompletedHandlerDeps): DomainEventHandler {
  return async (payload): Promise<void> => {
    const { workerId } = payload as { workerId?: unknown };
    if (typeof workerId !== 'string' || workerId.length === 0) {
      throw new Error('Invalid worker.registration_completed payload (workerId)');
    }
    await deps.handle.execute({ regua: 'R02_PENDING_PROFILE', event: { type: 'REGISTRATION_COMPLETED' }, workerId, jobPostingId: null });
    await deps.next.execute(workerId);
  };
}
