import type { DomainEventHandler } from '../DomainEventProcessor';
import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import type { ReguaRepository } from '@modules/regua/application/ports';
import { isVacancyClosingStatus } from '@modules/matching/domain/vacancyLifecycle';
import { VACANCY_CLOSED_EVENT, type VacancyClosedPayload } from '@modules/regua/domain/types';

export type ReguaVacancyClosedHandlerDeps = {
  repo: Pick<ReguaRepository, 'findOpenInstancesByVacancy'>;
  handle: Pick<HandleReguaEventUseCase, 'execute'>;
};

/**
 * Handler de `vacancy.closed` (spec 123 T045, E028): a vaga fechou/baixou → C-E (aviso de vaga encerrada) em TODA R01 aberta
 * dela. Idempotente: R01 já fechada não aparece na busca; C-E já disparado é no-op na máquina. Uma falha não deixa as outras
 * R01 sem o aviso: tenta todas e propaga o 1º erro para o evento ser retentado. Só ids no erro; nada de PII.
 */
export function createReguaVacancyClosedHandler(deps: ReguaVacancyClosedHandlerDeps): DomainEventHandler {
  return async (payload): Promise<void> => {
    const { vacancyId, status } = payload as Partial<VacancyClosedPayload>;
    if (typeof vacancyId !== 'string' || !vacancyId || !isVacancyClosingStatus(status)) {
      throw new Error(`Invalid ${VACANCY_CLOSED_EVENT} payload (vacancyId, status)`);
    }
    const open = await deps.repo.findOpenInstancesByVacancy('R01_INVITE', vacancyId);
    const results = await Promise.allSettled(
      open.map((i) => deps.handle.execute({ regua: 'R01_INVITE', event: { type: 'VACANCY_CLOSED' }, workerId: i.workerId, jobPostingId: vacancyId })),
    );
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  };
}
