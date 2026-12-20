import type { DomainEventHandler } from '../DomainEventProcessor';
import type { OpenReguaUseCase } from '@modules/regua/application/OpenReguaUseCase';
import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import type { ReguaRepository } from '@modules/regua/application/ports';

export type ReguaRegistrationCompletedHandlerDeps = {
  open: Pick<OpenReguaUseCase, 'execute'>;
  handle: Pick<HandleReguaEventUseCase, 'execute'>;
  vacancies: Pick<ReguaRepository, 'listPendingPrescreeningVacancies'>;
};

/**
 * Handler de `worker.registration_completed` (spec 123 DF-17, SUP-37): o cadastro completo fecha a Régua 02 do AT
 * (STOPPED_BY_EVENT) e abre a Régua 03 em cada vaga em que ele se postulou e ainda deve a
 * pré-seleção (convite, aprovado ou rejeitado não recebem "falta poco"). Fecha ANTES de abrir: a R03 lê "R02 aberta" para decidir a
 * variante do P-L3. Idempotente: sem R02 aberta o evento é no-op; R03 já aberta devolve `opened:false`. Só ids; nada de PII.
 */
export function createReguaRegistrationCompletedHandler(deps: ReguaRegistrationCompletedHandlerDeps): DomainEventHandler {
  return async (payload): Promise<void> => {
    const { workerId } = payload as { workerId?: unknown };
    if (typeof workerId !== 'string' || workerId.length === 0) {
      throw new Error('Invalid worker.registration_completed payload (workerId)');
    }
    await deps.handle.execute({ regua: 'R02_PENDING_PROFILE', event: { type: 'REGISTRATION_COMPLETED' }, workerId, jobPostingId: null });
    for (const { jobPostingId } of await deps.vacancies.listPendingPrescreeningVacancies(workerId)) {
      await deps.open.execute({ regua: 'R03_PRESCREENING', workerId, jobPostingId });
    }
  };
}
