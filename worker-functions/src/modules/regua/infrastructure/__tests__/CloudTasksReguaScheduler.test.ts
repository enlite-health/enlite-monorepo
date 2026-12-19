import { reportError } from '@shared/logging';
import { CloudTasksReguaScheduler } from '../CloudTasksReguaScheduler';

jest.mock('@shared/logging', () => ({ reportError: jest.fn(), logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));

const STEP = '11111111-2222-3333-4444-555555555555';
const DUE = new Date('2026-12-20T14:30:00.000Z');
const DUE_S = Math.floor(DUE.getTime() / 1000);

function fakeClient(scheduleImpl?: () => Promise<string | null>) {
  return {
    schedule: jest.fn(scheduleImpl ?? (async () => 'task-name')),
    deleteTask: jest.fn(async () => undefined),
  };
}

describe('CloudTasksReguaScheduler', () => {
  it('agenda task regua-<stepId>-<due_at em s> na fila regua-steps com scheduleTime=due_at e corpo só com o stepId', async () => {
    const c = fakeClient();
    await new CloudTasksReguaScheduler(c as never).schedule(STEP, DUE);
    expect(c.schedule).toHaveBeenCalledWith({
      queue: 'regua-steps',
      url: `/api/internal/regua/steps/${STEP}/fire`,
      body: { stepId: STEP },
      scheduleTime: DUE.toISOString(),
      taskId: `regua-${STEP}-${DUE_S}`,
    });
  });

  it('reagendar o mesmo passo com outro due_at cria task nova (nome diferente); mesmo due_at repete o nome (SUP-29)', async () => {
    const c = fakeClient();
    const s = new CloudTasksReguaScheduler(c as never);
    const later = new Date(DUE.getTime() + 10 * 3600 * 1000);
    await s.schedule(STEP, DUE);
    await s.schedule(STEP, later);
    await s.schedule(STEP, DUE);
    const ids = (c.schedule.mock.calls as unknown as { taskId: string }[][]).map((call) => call[0].taskId);
    expect(ids).toEqual([`regua-${STEP}-${DUE_S}`, `regua-${STEP}-${Math.floor(later.getTime() / 1000)}`, `regua-${STEP}-${DUE_S}`]);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('task já existente (ALREADY_EXISTS, código 6) é tratada como agendada: não lança', async () => {
    const c = fakeClient(async () => { throw Object.assign(new Error('6 ALREADY_EXISTS'), { code: 6 }); });
    await expect(new CloudTasksReguaScheduler(c as never).schedule(STEP, DUE)).resolves.toBeUndefined();
  });

  it('outro erro do Cloud Tasks propaga', async () => {
    const c = fakeClient(async () => { throw Object.assign(new Error('boom'), { code: 14 }); });
    await expect(new CloudTasksReguaScheduler(c as never).schedule(STEP, DUE)).rejects.toThrow('boom');
  });

  it('cancel apaga a task pelo nome completo e ignora NOT_FOUND (código 5)', async () => {
    const c = fakeClient();
    process.env.GCP_PROJECT_ID = 'proj-x';
    const s = new CloudTasksReguaScheduler(c as never);
    await s.cancel(STEP, DUE);
    expect(c.deleteTask).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/queues/regua-steps/tasks/regua-${STEP}-${DUE_S}$`)));
    c.deleteTask.mockRejectedValueOnce(Object.assign(new Error('5 NOT_FOUND'), { code: 5 }));
    await expect(s.cancel(STEP, DUE)).resolves.toBeUndefined();
    delete process.env.GCP_PROJECT_ID;
  });

  it('cancel não lança em PERMISSION_DENIED (código 7): reporta só stepId/código, sem o texto do erro (prd 19/12: R02 não abria)', async () => {
    const c = fakeClient();
    c.deleteTask.mockRejectedValueOnce(Object.assign(new Error('7 PERMISSION_DENIED: cloudtasks.tasks.delete projects/x'), { code: 7 }));
    await expect(new CloudTasksReguaScheduler(c as never).cancel(STEP, DUE)).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledTimes(1);
    const [failure, ctx] = (reportError as jest.Mock).mock.calls[0];
    expect(ctx).toEqual({ source: 'CloudTasksReguaScheduler:cancel', stepId: STEP });
    expect(String(failure.message)).not.toContain('projects/x');
  });
});
