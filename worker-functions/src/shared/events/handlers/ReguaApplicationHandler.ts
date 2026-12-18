import type { DomainEventHandler } from '../DomainEventProcessor';
import type { OpenReguaUseCase } from '@modules/regua/application/OpenReguaUseCase';
import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import { routeOnApplication } from '@modules/regua/domain/regua02PendingProfile';
import { APPLICATION_CREATED_EVENT, type ApplicationCreatedPayload } from '@modules/regua/domain/types';

export type ReguaApplicationHandlerDeps = {
  open: Pick<OpenReguaUseCase, 'execute'>;
  handle: Pick<HandleReguaEventUseCase, 'execute'>;
  /** O dono da completude diz que o cadastro está completo. Indisponível = lança (nunca vira "incompleto"). */
  registrationComplete: (workerId: string) => Promise<boolean>;
};

const SOURCES: ReadonlyArray<ApplicationCreatedPayload['source']> = ['invite', 'portal', 'kanban'];
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * Handler de `application.created` (spec 123 DF-17): a postulação fecha a Régua 01 daquela vaga e abre a Régua 02
 * (cadastro incompleto, uma por worker) ou a 03 (completo, uma por vaga). Idempotente: reentrega não repete nada
 * (R01 já fechada → no-op; instância aberta → `opened:false`). Só ids e `source` no log de erro; nada de PII.
 */
export function createReguaApplicationHandler(deps: ReguaApplicationHandlerDeps): DomainEventHandler {
  return async (payload): Promise<void> => {
    const { workerId, vacancyId, applicationId, source } = payload as Partial<ApplicationCreatedPayload>;
    if (!isId(workerId) || !isId(vacancyId) || !isId(applicationId) || !SOURCES.includes(source as never)) {
      throw new Error(`Invalid ${APPLICATION_CREATED_EVENT} payload (applicationId, workerId, vacancyId, source)`);
    }
    await deps.handle.execute({ regua: 'R01_INVITE', event: { type: 'APPLIED' }, workerId, jobPostingId: vacancyId });
    const regua = routeOnApplication({ registrationComplete: await deps.registrationComplete(workerId), source: source! });
    await deps.open.execute({ regua, workerId, jobPostingId: regua === 'R03_PRESCREENING' ? vacancyId : null });
  };
}
