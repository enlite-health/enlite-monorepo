import type { DomainEventHandler } from '../DomainEventProcessor';
import type { OpenReguaUseCase } from '@modules/regua/application/OpenReguaUseCase';
import type { OpenNextPrescreeningUseCase } from '@modules/regua/application/OpenNextPrescreeningUseCase';
import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import type { ReguaRepository } from '@modules/regua/application/ports';
import { routeOnApplication } from '@modules/regua/domain/regua02PendingProfile';
import {
  APPLICATION_BLOCKED_EVENT, APPLICATION_CREATED_EVENT, APPLICATION_REJECTED_EVENT, type ApplicationBlockedPayload,
  type ApplicationCreatedPayload, type ApplicationRejectedPayload,
} from '@modules/regua/domain/types';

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
 * (cadastro incompleto, uma por worker) ou a 03 (completo, uma por pessoa: spec 137). Idempotente: reentrega não repete nada
 * (R01 já fechada → no-op; instância aberta → `opened:false`). Só ids e `source` no log de erro; nada de PII.
 */
export function createReguaApplicationHandler(deps: ReguaApplicationHandlerDeps): DomainEventHandler {
  return async (payload): Promise<void> => {
    const { workerId, vacancyId, applicationId, source } = payload as Partial<ApplicationCreatedPayload>;
    if (!isId(workerId) || !isId(vacancyId) || !isId(applicationId) || !SOURCES.includes(source as never)) {
      throw new Error(`Invalid ${APPLICATION_CREATED_EVENT} payload (applicationId, workerId, vacancyId, source)`);
    }
    await closeR01AndRoute(deps, { workerId, vacancyId, source: source! });
  };
}

/**
 * Handler de `application.blocked`: o prestador de cadastro incompleto tentou se candidatar e levou 403 (não nasce
 * candidatura, então não há `application.created`). Mesmo efeito da postulação — fecha a R01 da vaga e abre a R02 (uma
 * por worker; nova tentativa com a R02 aberta é `opened:false`) —, pela mesma função. Se o cadastro já fechou quando o
 * evento é processado, `routeOnApplication` manda para a R03 em vez de abrir uma R02 velha.
 */
export function createReguaApplicationBlockedHandler(deps: ReguaApplicationHandlerDeps): DomainEventHandler {
  return async (payload): Promise<void> => {
    const { workerId, vacancyId, source } = payload as Partial<ApplicationBlockedPayload>;
    if (!isId(workerId) || !isId(vacancyId) || !SOURCES.includes(source as never)) {
      throw new Error(`Invalid ${APPLICATION_BLOCKED_EVENT} payload (workerId, vacancyId, source)`);
    }
    await closeR01AndRoute(deps, { workerId, vacancyId, source: source! });
  };
}

/**
 * Handler de `application.rejected`: a candidatura foi levada a REJECTED à mão (Kanban ou quadro do encuadre) → a R03 da
 * vaga para (cancela os lembretes do questionário). Idempotente: sem R03 aberta (ou já encerrada) é no-op. Só ids no erro.
 * Parou uma sequência viva → a vez passa para o próximo questionário (spec 137); quem já tinha ignorado a sua não recebe outra.
 */
export function createReguaApplicationRejectedHandler(
  deps: Pick<ReguaApplicationHandlerDeps, 'handle'> & { next: Pick<OpenNextPrescreeningUseCase, 'execute'>; repo: Pick<ReguaRepository, 'findOpenInstances'> },
): DomainEventHandler {
  return async (payload): Promise<void> => {
    const { workerId, vacancyId } = payload as Partial<ApplicationRejectedPayload>;
    if (!isId(workerId) || !isId(vacancyId)) throw new Error(`Invalid ${APPLICATION_REJECTED_EVENT} payload (workerId, vacancyId)`);
    // The next one opens BEFORE this one stops, so a retry of the event still finds the live sequence.
    const live = await deps.repo.findOpenInstances({ workerId, regua: 'R03_PRESCREENING', jobPostingId: vacancyId });
    if (live.length > 0) await deps.next.execute(workerId, vacancyId);
    await deps.handle.execute({ regua: 'R03_PRESCREENING', event: { type: 'STOPPED' }, workerId, jobPostingId: vacancyId });
  };
}

async function closeR01AndRoute(deps: ReguaApplicationHandlerDeps, a: ApplicationBlockedPayload): Promise<void> {
  await deps.handle.execute({ regua: 'R01_INVITE', event: { type: 'APPLIED' }, workerId: a.workerId, jobPostingId: a.vacancyId });
  const regua = routeOnApplication({ registrationComplete: await deps.registrationComplete(a.workerId), source: a.source });
  await deps.open.execute({ regua, workerId: a.workerId, jobPostingId: regua === 'R03_PRESCREENING' ? a.vacancyId : null });
}
