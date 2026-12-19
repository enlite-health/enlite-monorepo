import { reportError } from '@shared/logging';
import { CloudTasksClient } from '@shared/events/CloudTasksClient';
import type { ReguaScheduler } from '../application/ports';

export const REGUA_QUEUE = 'regua-steps';
const GRPC_NOT_FOUND = 5;
const GRPC_ALREADY_EXISTS = 6;

const taskName = (stepId: string, dueAt: Date): string => `regua-${stepId}-${Math.floor(dueAt.getTime() / 1000)}`;

const hasCode = (err: unknown, code: number, text: string): boolean => {
  const e = err as { code?: unknown; message?: unknown };
  return e?.code === code || String(e?.message ?? '').includes(text);
};

/**
 * Agendador da régua em Cloud Tasks. Task nomeada `regua-<stepId>-<due_at em s>` (mesmo passo + mesmo due_at = mesma task; due_at novo = task nova, SUP-29); corpo só com o stepId (DF-24). Em NODE_ENV=test o CloudTasksClient vira log (sem rede).
 */
export class CloudTasksReguaScheduler implements ReguaScheduler {
  constructor(private readonly client: Pick<CloudTasksClient, 'schedule' | 'deleteTask'> = new CloudTasksClient()) {}

  async schedule(stepId: string, dueAt: Date): Promise<void> {
    try {
      await this.client.schedule({
        queue: REGUA_QUEUE,
        url: `/api/internal/regua/steps/${stepId}/fire`,
        body: { stepId },
        scheduleTime: dueAt.toISOString(),
        taskId: taskName(stepId, dueAt),
      });
    } catch (err) {
      if (!hasCode(err, GRPC_ALREADY_EXISTS, 'ALREADY_EXISTS')) throw err;
    }
  }

  async cancel(stepId: string, dueAt: Date): Promise<void> {
    const location = process.env.CLOUD_TASKS_QUEUE_LOCATION || 'southamerica-east1';
    const name = `projects/${process.env.GCP_PROJECT_ID || ''}/locations/${location}/queues/${REGUA_QUEUE}/tasks/${taskName(stepId, dueAt)}`;
    try {
      await this.client.deleteTask(name);
    } catch (err) {
      if (hasCode(err, GRPC_NOT_FOUND, 'NOT_FOUND')) return;
      // Best-effort: a task órfã dispara e o FireStepUseCase a ignora (status != SCHEDULED, linha 50; instância encerrada → CANCELLED, 53-55). Lançar aqui travava o fecho da R01 (prd 19/12, PERMISSION_DENIED).
      const failure = new Error('ReguaCancelTaskFailed');
      failure.name = String((err as { code?: unknown } | null)?.code ?? 'Error'); // só o code: o texto do erro traz o nome da task/projeto
      reportError(failure, { source: 'CloudTasksReguaScheduler:cancel', stepId });
    }
  }
}
