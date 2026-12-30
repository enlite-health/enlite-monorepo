import type { DomainEventHandler } from '../DomainEventProcessor';
import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import type { OpenNextPrescreeningUseCase } from '@modules/regua/application/OpenNextPrescreeningUseCase';
import type { ReguaRepository } from '@modules/regua/application/ports';
import { isVacancyClosingStatus } from '@modules/matching/domain/vacancyLifecycle';
import { VACANCY_CLOSED_EVENT, type VacancyClosedPayload } from '@modules/regua/domain/types';

export type ReguaVacancyClosedHandlerDeps = {
  repo: Pick<ReguaRepository, 'findOpenInstancesByVacancy'>;
  handle: Pick<HandleReguaEventUseCase, 'execute'>;
  next: Pick<OpenNextPrescreeningUseCase, 'execute'>;
};

/** O que cada régua da vaga recebe quando ela fecha: a R01 avisa (C-E); a do questionário e a do encuadre só param. */
const ON_CLOSE = [
  { regua: 'R01_INVITE', event: { type: 'VACANCY_CLOSED' } },
  { regua: 'R03_PRESCREENING', event: { type: 'STOPPED' } },
  { regua: 'R04_ENCUADRE', event: { type: 'STOPPED' } },
] as const;

/**
 * Handler de `vacancy.closed` (spec 123 T045, E028): a vaga fechou/baixou → C-E (aviso de vaga encerrada) em TODA R01 aberta
 * dela, e STOPPED em toda R03/R04 aberta (sem isso o lembrete do questionário e do encuadre seguia saindo). A R02 é do cadastro,
 * não da vaga: fica. Idempotente: instância já fechada não aparece na busca. Uma falha não deixa as outras sem o aviso/parada:
 * tenta todas e propaga o 1º erro para o evento ser retentado. Só ids no erro; nada de PII.
 */
export function createReguaVacancyClosedHandler(deps: ReguaVacancyClosedHandlerDeps): DomainEventHandler {
  return async (payload): Promise<void> => {
    const { vacancyId, status } = payload as Partial<VacancyClosedPayload>;
    if (typeof vacancyId !== 'string' || !vacancyId || !isVacancyClosingStatus(status)) {
      throw new Error(`Invalid ${VACANCY_CLOSED_EVENT} payload (vacancyId, status)`);
    }
    const calls = await Promise.all(
      ON_CLOSE.map(async ({ regua, event }) =>
        (await deps.repo.findOpenInstancesByVacancy(regua, vacancyId)).map(
          (i) => async () => {
            // Spec 137: the next questionnaire opens BEFORE this one stops, so a retry of the event still finds who needs it.
            if (regua === 'R03_PRESCREENING') await deps.next.execute(i.workerId, vacancyId);
            await deps.handle.execute({ regua, event, workerId: i.workerId, jobPostingId: vacancyId } as Parameters<typeof deps.handle.execute>[0]);
          },
        ),
      ),
    );
    const results = await Promise.allSettled(calls.flat().map((call) => call()));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  };
}
