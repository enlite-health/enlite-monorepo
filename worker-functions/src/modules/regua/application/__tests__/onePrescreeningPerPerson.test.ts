// Spec 137: one questionnaire sequence (R03) per person. In-memory doubles: no network, no real channel.
import { FireStepUseCase } from '../FireStepUseCase';
import { HandleReguaEventUseCase } from '../HandleReguaEventUseCase';
import { OpenNextPrescreeningUseCase } from '../OpenNextPrescreeningUseCase';
import { OpenReguaUseCase } from '../OpenReguaUseCase';
import type { StepCode } from '../../domain/types';
import {
  FakeClock, FakeComposer, FakeEmailSender, FakeFacts, FakeLinkSigner, FakeOutbox, FakeScheduler, InMemoryReguaRepository,
} from './reguaFakes';

const W = 'worker-qa-1';
const T0 = new Date('2026-12-17T15:00:00Z'); // 12:00 in Buenos Aires: inside the 8-21 h window

function setup() {
  const base = { repo: new InMemoryReguaRepository(), scheduler: new FakeScheduler(), clock: new FakeClock(T0), facts: new FakeFacts() };
  const outbox = new FakeOutbox();
  const email = new FakeEmailSender();
  const openRegua = new OpenReguaUseCase(base);
  return {
    ...base, outbox, email,
    open: (jobPostingId: string) => openRegua.execute({ regua: 'R03_PRESCREENING', workerId: W, jobPostingId }),
    handle: new HandleReguaEventUseCase(base),
    next: new OpenNextPrescreeningUseCase(base),
    fire: new FireStepUseCase({
      ...base, outbox, email, composer: new FakeComposer(), signer: new FakeLinkSigner(), isProduction: false, reportError: () => undefined,
    }),
  };
}
type Env = ReturnType<typeof setup>;

const openVacancies = (e: Env) => e.repo.instances.filter((i) => !i.endedAt).map((i) => i.jobPostingId);
/** Sequences that were already open side by side before the rule existed. */
async function openedBeforeTheRule(e: Env, vacancies: string[]): Promise<void> {
  for (const jobPostingId of vacancies) {
    const i = (await e.repo.openInstance({ regua: 'R03_PRESCREENING', workerId: W, jobPostingId, startedAt: T0 }))!;
    await e.repo.scheduleSteps(i.id, (['WHATSAPP', 'EMAIL'] as const).map((medium) => ({ stepCode: 'P0', medium, variant: 'NONE', dueAt: T0 })));
    await e.repo.scheduleSteps(i.id, [{ stepCode: 'P_L1', medium: 'WHATSAPP', variant: 'NONE', dueAt: new Date(T0.getTime() + 30 * 60_000) }]);
  }
}
async function fireAll(e: Env, code: StepCode): Promise<void> {
  for (const s of e.repo.steps.filter((x) => x.stepCode === code && x.status === 'SCHEDULED')) {
    if (s.dueAt > e.clock.current) e.clock.current = s.dueAt;
    await e.fire.execute(s.id);
  }
}
const event = (e: Env, jobPostingId: string, type: 'COMPLETED' | 'STOPPED') =>
  e.handle.execute({ regua: 'R03_PRESCREENING', workerId: W, jobPostingId, event: { type } });

describe('one questionnaire sequence per person', () => {
  it('does not open a second one while the first is still owed', async () => {
    const e = setup();
    expect((await e.open('v-1')).opened).toBe(true);
    expect(await e.open('v-2')).toEqual({ opened: false });
    expect(openVacancies(e)).toEqual(['v-1']);
  });

  it('a sequence whose questionnaire is no longer owed does not hold the turn', async () => {
    const e = setup();
    await e.open('v-1');
    e.facts.done.add('v-1');
    expect((await e.open('v-2')).opened).toBe(true);
  });

  it('a stuck sequence (every step overdue, task lost) does not hold the turn', async () => {
    const e = setup();
    await openedBeforeTheRule(e, ['v-1']);
    e.clock.current = new Date(T0.getTime() + 2 * 3_600_000);
    expect((await e.open('v-2')).opened).toBe(true);
  });

  it('three already open: only the oldest sends and the others end', async () => {
    const e = setup();
    await openedBeforeTheRule(e, ['v-1', 'v-2', 'v-3']);
    e.facts.pending = ['v-3', 'v-2', 'v-1'];
    await fireAll(e, 'P0');
    expect([e.outbox.rows.map((r) => r.jobPostingId), e.email.sent.length]).toEqual([['v-1'], 1]);
    expect(e.repo.instances.map((i) => i.endReason)).toEqual([null, 'STOPPED_BY_EVENT', 'STOPPED_BY_EVENT']);
  });

  it('the oldest is no longer owed: it ends and the second one takes the turn', async () => {
    const e = setup();
    await openedBeforeTheRule(e, ['v-1', 'v-2']);
    e.facts.done.add('v-1');
    await fireAll(e, 'P0');
    expect(e.outbox.rows.map((r) => r.jobPostingId)).toEqual(['v-2']);
    expect(openVacancies(e)).toEqual(['v-2']);
  });
});

describe('OpenNextPrescreeningUseCase', () => {
  it('completed: the OK is kept and the next one starts, although the completion is not visible yet', async () => {
    const e = setup();
    await e.open('v-1');
    e.facts.pending = ['v-1', 'v-2', 'v-3'];
    await event(e, 'v-1', 'COMPLETED');
    await e.next.execute(W, 'v-1');
    expect(openVacancies(e)).toEqual(['v-1', 'v-2']);
    e.facts.done.add('v-1');
    await fireAll(e, 'OK');
    await fireAll(e, 'P0');
    expect(e.outbox.rows.map((r) => [r.jobPostingId, r.templateSlug])).toEqual([['v-1', 'regua_ok'], ['v-2', 'regua_p0']]);
    expect(e.repo.instances.map((i) => i.endReason)).toEqual(['SEQUENCE_FINISHED', null]);
  });

  it('withdrew: the next one starts', async () => {
    const e = setup();
    await e.open('v-1');
    e.facts.pending = ['v-1', 'v-2'];
    await event(e, 'v-1', 'STOPPED');
    await e.next.execute(W, 'v-1');
    expect(openVacancies(e)).toEqual(['v-2']);
  });

  it('nothing pending: opens nothing', async () => {
    const e = setup();
    await e.next.execute(W, 'v-1');
    expect(e.repo.instances).toHaveLength(0);
  });

  it('registration pending (R02 open): waits for the registration', async () => {
    const e = setup();
    e.facts.pending = ['v-1'];
    await e.repo.openInstance({ regua: 'R02_PENDING_PROFILE', workerId: W, jobPostingId: null, startedAt: T0 });
    await e.next.execute(W);
    expect(e.repo.instances).toHaveLength(1);
  });

  it('ignored until the last step: nothing else opens', async () => {
    const e = setup();
    await e.open('v-1');
    e.facts.pending = ['v-1', 'v-2'];
    for (const code of ['P0', 'P_L1', 'P_L2', 'P_L3', 'P_L4', 'P_E'] as const) await fireAll(e, code);
    expect(e.repo.instances.map((i) => [i.jobPostingId, i.endReason])).toEqual([['v-1', 'SEQUENCE_FINISHED']]);
  });

  it('decided by the team without an event: the step stops the sequence and the next one starts', async () => {
    const e = setup();
    await e.open('v-1');
    e.facts.pending = ['v-2'];
    e.facts.done.add('v-1');
    await fireAll(e, 'P0');
    expect(openVacancies(e)).toEqual(['v-2']);
  });

  it('a failure while passing the turn: the retry of the same step passes it', async () => {
    const e = setup();
    await e.open('v-1');
    e.facts.pending = ['v-2'];
    e.facts.done.add('v-1');
    jest.spyOn(e.facts, 'nextPrescreening').mockRejectedValueOnce(new Error('database down'));
    const step = e.repo.step('P0', 'WHATSAPP').id;
    await expect(e.fire.execute(step)).rejects.toThrow('database down');
    await e.fire.execute(step);
    expect(openVacancies(e)).toEqual(['v-2']);
  });
});
