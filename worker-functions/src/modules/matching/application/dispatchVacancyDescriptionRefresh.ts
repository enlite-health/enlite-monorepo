/**
 * dispatchVacancyDescriptionRefresh — o horário foi editado no SERVIÇO do paciente (a vaga o lê de lá): regera a
 * descrição pública das vagas publicadas do serviço, pelo mesmo `propagateVacancyEdit` do PUT da vaga.
 *
 * Roda depois do commit e fora da resposta (LLM nunca no caminho síncrono), uma vaga por vez. Falha é reportada e o
 * aviso `vacancy_source_change_notices` (campo `schedule`) continua aberto na tela da vaga.
 */
import { withSystemDbContext } from '@shared/database/requestDbSession';
import { loggingAls, reportError } from '@shared/logging';
import { TalentumDescriptionService } from '../../integration/infrastructure/TalentumDescriptionService';
import { propagateVacancyEdit, type VacancyEditPropagationDeps } from './propagateVacancyEdit';

export function dispatchVacancyDescriptionRefresh(
  vacancyIds: readonly string[],
  actorUid: string,
  describer?: VacancyEditPropagationDeps['describer'],
): void {
  if (vacancyIds.length === 0) return;
  const actor = {
    actorUserId: actorUid,
    actorType: 'HUMAN' as const,
    actorLabel: 'contracted_service_schedule_edit',
    traceId: loggingAls.getStore()?.traceId ?? null,
  };
  setImmediate(() => {
    void withSystemDbContext('job:vacancy-description-refresh', async () => {
      const deps = { describer: describer ?? new TalentumDescriptionService() };
      for (const vacancyId of vacancyIds) {
        const result = await propagateVacancyEdit({ vacancyId, published: true, scheduleChanged: true, actor }, deps);
        if (result?.status === 'FAILED') {
          reportError(new Error(result.message), { source: 'dispatchVacancyDescriptionRefresh', jobPostingId: vacancyId });
        }
      }
    }).catch((err: unknown) => {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'dispatchVacancyDescriptionRefresh' });
    });
  });
}
