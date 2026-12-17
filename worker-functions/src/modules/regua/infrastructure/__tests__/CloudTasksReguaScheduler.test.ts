import { CloudTasksReguaScheduler } from '../CloudTasksReguaScheduler';

const STEP = '11111111-2222-3333-4444-555555555555';
const DUE = new Date('2026-12-20T14:30:00.000Z');

function fakeClient(scheduleImpl?: () => Promise<string | null>) {
  return {
    schedule: jest.fn(scheduleImpl ?? (async () => 'task-name')),
    deleteTask: jest.fn(async () => undefined),
  };
}

describe('CloudTasksReguaScheduler', () => {
  it('agenda task regua-<stepId> na fila regua-steps com scheduleTime=due_at e corpo só com o stepId', async () => {
    const c = fakeClient();
    await new CloudTasksReguaScheduler(c as never).schedule(STEP, DUE);
    expect(c.schedule).toHaveBeenCalledWith({
      queue: 'regua-steps',
      url: `/api/internal/regua/steps/${STEP}/fire`,
      body: { stepId: STEP },
      scheduleTime: DUE.toISOString(),
      taskId: `regua-${STEP}`,
    });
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
    await s.cancel(STEP);
    expect(c.deleteTask).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/queues/regua-steps/tasks/regua-${STEP}$`)));
    c.deleteTask.mockRejectedValueOnce(Object.assign(new Error('5 NOT_FOUND'), { code: 5 }));
    await expect(s.cancel(STEP)).resolves.toBeUndefined();
    delete process.env.GCP_PROJECT_ID;
  });
});
