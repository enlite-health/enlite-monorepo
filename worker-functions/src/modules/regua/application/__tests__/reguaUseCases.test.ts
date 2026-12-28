// T039 (spec 123): casos de uso da régua com repositório/sender/scheduler/outbox em memória. Zero rede, zero canal real.
import { FireStepUseCase } from '../FireStepUseCase';
import { HandleReguaEventUseCase } from '../HandleReguaEventUseCase';
import { OpenReguaUseCase } from '../OpenReguaUseCase';
import type { R04Event } from '../../domain/regua04Encuadre';
import type { ReguaKind } from '../../domain/types';
import {
  FakeClock, FakeComposer, FakeEmailSender, FakeFacts, FakeLinkSigner, FakeOutbox, FakeScheduler, InMemoryReguaRepository,
} from './reguaFakes';

const W = 'worker-qa-1';
const JOB = 'job-qa-1';
const T0 = new Date('2026-12-17T15:00:00Z'); // 12:00 em Buenos Aires: dentro da janela 8–21 h
const slot = (day: number, hour: number): Date => new Date(Date.UTC(2026, 11, day, hour));
const SLOTS = [slot(21, 13), slot(21, 15), slot(22, 13)];

function setup(opts: { isProduction?: boolean } = {}) {
  const repo = new InMemoryReguaRepository();
  const scheduler = new FakeScheduler();
  const clock = new FakeClock(T0);
  const facts = new FakeFacts();
  const composer = new FakeComposer();
  const outbox = new FakeOutbox();
  const email = new FakeEmailSender();
  const signer = new FakeLinkSigner();
  const reported: { err: Error; ctx: Record<string, string> }[] = [];
  const base = { repo, scheduler, clock, facts };
  return {
    repo, scheduler, clock, facts, composer, outbox, email, signer, reported,
    open: new OpenReguaUseCase(base),
    handle: new HandleReguaEventUseCase(base),
    fire: new FireStepUseCase({
      ...base, composer, outbox, email, signer, isProduction: opts.isProduction ?? false,
      reportError: (err, ctx) => { reported.push({ err, ctx }); },
    }),
  };
}
type Env = ReturnType<typeof setup>;

const open = (e: Env, regua: ReguaKind, jobPostingId: string | null = JOB) => e.open.execute({ regua, workerId: W, jobPostingId });
// SUP-29: o disparo só age com due_at <= agora; o teste faz a task "chegar" na hora do passo.
const dueId = (e: Env, code: Parameters<Env['repo']['step']>[0], medium: Parameters<Env['repo']['step']>[1]): string => {
  const s = e.repo.step(code, medium);
  if (s.dueAt > e.clock.current) e.clock.current = s.dueAt;
  return s.id;
};
const fireAll = async (e: Env, code: Parameters<Env['repo']['step']>[0]) => {
  for (const s of e.repo.steps.filter((x) => x.stepCode === code && x.status === 'SCHEDULED')) await e.fire.execute(s.id);
};

describe('OpenReguaUseCase', () => {
  it('R01 abre a instância, grava 4 passos x 2 meios e agenda uma task por passo', async () => {
    const e = setup();
    const r = await open(e, 'R01_INVITE');
    expect(r.opened).toBe(true);
    expect(e.repo.steps).toHaveLength(8);
    expect(e.scheduler.scheduled.map((s) => s.stepId).sort()).toEqual(e.repo.steps.map((s) => s.id).sort());
  });

  it('abrir de novo a mesma chave não duplica passo nem task', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    const again = await open(e, 'R01_INVITE');
    expect(again.opened).toBe(false);
    expect(e.repo.steps).toHaveLength(8);
    expect(e.scheduler.scheduled).toHaveLength(8);
  });

  it('R02 usa a lista de vagas do repositório: 2 vagas = T1 MULTI; o T3 é TIMER', async () => {
    const e = setup();
    e.repo.vacancies = [{ jobPostingId: 'a', title: 'x' }, { jobPostingId: 'b', title: 'y' }];
    await open(e, 'R02_PENDING_PROFILE', null);
    expect(e.repo.step('T1', 'WHATSAPP').variant).toBe('MULTI');
    expect(e.repo.step('T3', 'TIMER').status).toBe('SCHEDULED');
  });
});

describe('HandleReguaEventUseCase (R04)', () => {
  const verdict = (e: Env, slots = SLOTS) =>
    e.handle.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB, event: { type: 'VERDICT', verdict: 'QUALIFIED', slots } });
  const pick = (e: Env, choice: 1 | 2 | 3) =>
    e.handle.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB, event: { type: 'SLOT_PICKED', choice } });

  it('S2 persiste os 3 horários oferecidos no passo (SUP-24) e o composer os recebe do passo gravado', async () => {
    const e = setup();
    await open(e, 'R04_ENCUADRE');
    await verdict(e);
    expect(e.repo.step('S2', 'WHATSAPP').offeredSlots).toEqual(SLOTS);
    await fireAll(e, 'S0');
    await e.fire.execute(e.repo.step('S2', 'WHATSAPP').id);
    const call = e.composer.inputs.find((i) => i.step.stepCode === 'S2' && i.step.medium === 'WHATSAPP');
    expect(call?.step.offeredSlots).toEqual(SLOTS);
  });

  it('sem agenda do recrutador: S2 nasce SKIPPED/NO_RECRUITER_CALENDAR, abre VALIDATE_SHIFTS e não agenda task (SUP-20)', async () => {
    const e = setup();
    e.facts.facts = { ...e.facts.facts, hasRecruiterCalendar: false };
    await open(e, 'R04_ENCUADRE');
    const before = e.scheduler.scheduled.length;
    await verdict(e);
    expect(e.repo.step('S2', 'WHATSAPP')).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_RECRUITER_CALENDAR' });
    expect(e.repo.signals.map((s) => s.kind)).toEqual(['VALIDATE_SHIFTS']);
    expect(e.scheduler.scheduled).toHaveLength(before);
  });

  it('escolha "2" usa o horário gravado no passo: S4 24 h = horário 2 menos 24 h; S2R e S2_END são cancelados', async () => {
    const e = setup();
    await open(e, 'R04_ENCUADRE');
    await verdict(e);
    await pick(e, 2);
    expect(e.repo.step('S4_24H', 'WHATSAPP').dueAt).toEqual(new Date(SLOTS[1].getTime() - 86_400_000));
    expect(e.repo.step('S2R', 'WHATSAPP').status).toBe('CANCELLED');
    expect(e.repo.step('S2_END', 'TIMER').status).toBe('CANCELLED');
    expect(e.scheduler.cancelled).toContain(e.repo.step('S2_END', 'TIMER').id);
  });

  it('escolha sem horário oferecido (nenhum S2 gravado) não faz nada', async () => {
    const e = setup();
    await open(e, 'R04_ENCUADRE');
    const r = await pick(e, 1);
    expect(r.applied).toBe(false);
    expect(e.repo.has('S3')).toBe(false);
  });

  it('slotReoffered é derivado do passo S2_RE: 1º SLOT_TAKEN reoferece, o 2º só abre VALIDATE_SHIFTS (SUP-23)', async () => {
    const e = setup();
    await open(e, 'R04_ENCUADRE');
    await verdict(e);
    const taken = () => e.handle.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB, event: { type: 'SLOT_TAKEN', slots: SLOTS } });
    await taken();
    expect(e.repo.has('S2_RE')).toBe(true);
    expect(e.repo.signals).toHaveLength(0);
    await taken();
    expect(e.repo.steps.filter((s) => s.stepCode === 'S2_RE')).toHaveLength(2); // 1 por meio, nenhum novo
    expect(e.repo.signals.map((s) => s.kind)).toEqual(['VALIDATE_SHIFTS']);
  });

  it('noShowRescheduled é derivado do passo S4B: 1º no-show oferece S4B, o 2º encerra sem nova oferta', async () => {
    const e = setup();
    await open(e, 'R04_ENCUADRE');
    await verdict(e);
    await pick(e, 1);
    e.clock.current = new Date(T0.getTime() + 60_000);
    const absent = () => e.handle.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB, event: { type: 'ATTENDANCE', attendance: 'absent', slots: SLOTS } });
    await absent();
    expect(e.repo.has('S4B')).toBe(true);
    expect(e.repo.instances[0].endedAt).toBeNull();
    await pick(e, 3); // S4B é o último oferecido: o encuadre remarcado usa os passos *_RE
    expect(e.repo.has('S3_RE')).toBe(true);
    e.clock.current = new Date(T0.getTime() + 120_000);
    await absent();
    expect(e.repo.instances[0]).toMatchObject({ endReason: 'SEQUENCE_FINISHED' });
    expect(e.repo.steps.filter((s) => s.stepCode === 'S4B')).toHaveLength(2);
  });

  it('veredito em dúvida abre VALIDATE_SHIFTS e a aprovação do recrutador oferece o S2 (fase derivada do sinal)', async () => {
    const e = setup();
    await open(e, 'R04_ENCUADRE');
    const run = (event: R04Event) => e.handle.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB, event });
    await run({ type: 'VERDICT', verdict: 'IN_DOUBT', slots: [] });
    expect(e.repo.signals.map((s) => s.kind)).toEqual(['VALIDATE_SHIFTS']);
    await run({ type: 'S1B_APPROVED', slots: SLOTS });
    expect(e.repo.step('S2', 'EMAIL').offeredSlots).toEqual(SLOTS);
  });
});

describe('HandleReguaEventUseCase (R01/R03)', () => {
  it('R01 APPLIED cancela os passos pendentes (e as tasks) e encerra a instância', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    await e.handle.execute({ regua: 'R01_INVITE', workerId: W, jobPostingId: JOB, event: { type: 'APPLIED' } });
    expect(e.repo.steps.every((s) => s.status === 'CANCELLED')).toBe(true);
    expect(e.scheduler.cancelled).toHaveLength(8);
    expect(e.repo.instances[0]).toMatchObject({ endReason: 'STOPPED_BY_EVENT' });
  });

  it('motivo do declínio é gravado mesmo com a instância já encerrada (a R terminou antes da resposta)', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    await e.handle.execute({ regua: 'R01_INVITE', workerId: W, jobPostingId: JOB, event: { type: 'DECLINED' } });
    await fireAll(e, 'R'); // R enviada: a instância termina
    expect(e.repo.instances[0].endedAt).not.toBeNull();
    await e.handle.execute({ regua: 'R01_INVITE', workerId: W, jobPostingId: JOB, event: { type: 'REASON', reason: 'DISTANCIA' } });
    expect(e.repo.declineReasons).toEqual([{ workerId: W, jobPostingId: JOB, reason: 'DISTANCIA' }]);
  });

  it('R03 COMPLETED agenda o OK e cancela lembretes; evento sem instância aberta é ignorado', async () => {
    const e = setup();
    const none = await e.handle.execute({ regua: 'R03_PRESCREENING', workerId: W, jobPostingId: JOB, event: { type: 'COMPLETED' } });
    expect(none.applied).toBe(false);
    await open(e, 'R03_PRESCREENING');
    await e.handle.execute({ regua: 'R03_PRESCREENING', workerId: W, jobPostingId: JOB, event: { type: 'COMPLETED' } });
    expect(e.repo.step('OK', 'WHATSAPP').status).toBe('SCHEDULED');
    expect(e.repo.step('P_L1', 'WHATSAPP').status).toBe('CANCELLED');
  });
});

describe('FireStepUseCase', () => {
  it('disparo 2x do mesmo passo = 1 envio (só age em SCHEDULED)', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    const id = e.repo.step('C0', 'WHATSAPP').id;
    expect((await e.fire.execute(id)).outcome).toBe('SENT');
    expect((await e.fire.execute(id)).outcome).toBe('IGNORED');
    expect(e.outbox.rows).toHaveLength(1);
    expect(e.repo.step('C0', 'WHATSAPP')).toMatchObject({ status: 'QUEUED' });
    expect(e.repo.refs.get(id)).toEqual({ outboxId: 'outbox-1' });
  });

  it('disparo antes do due_at (task velha após reagendar) = no-op: 0 envio, passo segue SCHEDULED; depois do due_at = 1 envio (SUP-29)', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    const step = e.repo.step('C0', 'WHATSAPP');
    step.dueAt = new Date(T0.getTime() + 3600 * 1000);
    expect((await e.fire.execute(step.id)).outcome).toBe('IGNORED');
    expect(e.outbox.rows).toHaveLength(0);
    expect(e.repo.step('C0', 'WHATSAPP').status).toBe('SCHEDULED');
    e.clock.current = new Date(step.dueAt.getTime() + 1000);
    expect((await e.fire.execute(step.id)).outcome).toBe('SENT');
    expect(e.outbox.rows).toHaveLength(1);
  });

  it('task do Cloud Tasks chega até 1 s antes do due_at (o agendamento corta os milissegundos) = dispara, não perde o passo', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    const step = e.repo.step('C0', 'WHATSAPP');
    step.dueAt = new Date(T0.getTime() + 3600 * 1000 + 898);
    e.clock.current = new Date(Math.floor(step.dueAt.getTime() / 1000) * 1000); // a hora em que a task chega
    expect((await e.fire.execute(step.id)).outcome).toBe('SENT');
    expect(e.outbox.rows).toHaveLength(1);
  });

  it('task que chega mais de 5 s antes do due_at segue ignorada (a folga é só para o corte de milissegundos)', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    const step = e.repo.step('C0', 'WHATSAPP');
    step.dueAt = new Date(e.clock.current.getTime() + 5_001);
    expect((await e.fire.execute(step.id)).outcome).toBe('IGNORED');
    expect(e.outbox.rows).toHaveLength(0);
  });

  it('WhatsApp vai para o outbox com o slug do catálogo; e-mail vai ao sender com o id da mensagem gravado no passo', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    await e.fire.execute(e.repo.step('C0', 'WHATSAPP').id);
    await e.fire.execute(e.repo.step('C0', 'EMAIL').id);
    expect(e.outbox.rows[0]).toMatchObject({ workerId: W, jobPostingId: JOB, templateSlug: 'regua_c0' });
    expect(e.email.sent).toHaveLength(1);
    expect(e.repo.refs.get(e.repo.step('C0', 'EMAIL').id)).toEqual({ emailMessageId: 'test-sink-1' });
    expect(e.composer.inputs.find((i) => i.step.medium === 'EMAIL')?.linkToken).toBe(`tok-${e.repo.step('C0', 'EMAIL').id}`);
  });

  it('opt-out no meio da sequência: SKIPPED/OPT_OUT nos dois meios, 0 outbox e 0 sender', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    e.facts.recipientRow = { ...e.facts.recipientRow!, optedOut: true };
    await e.fire.execute(dueId(e, 'C_L1', 'WHATSAPP'));
    await e.fire.execute(dueId(e, 'C_L1', 'EMAIL'));
    expect(e.repo.step('C_L1', 'WHATSAPP')).toMatchObject({ status: 'SKIPPED', skipReason: 'OPT_OUT' });
    expect(e.repo.step('C_L1', 'EMAIL')).toMatchObject({ status: 'SKIPPED', skipReason: 'OPT_OUT' });
    expect(e.outbox.rows).toHaveLength(0);
    expect(e.email.sent).toHaveLength(0);
  });

  it.each([
    ['is_test em produção', { isTest: true }, true, 'IS_TEST'],
    ['sem consentimento (C1)', { hasLink: false }, false, 'SIN_VINCULO'],
    ['país bloqueado (C2)', { country: 'BR' }, false, 'COUNTRY_BLOCKED'],
  ])('%s: EMAIL SKIPPED e 0 chamada ao sender (CA-12)', async (_n, patch, isProduction, reason) => {
    const e = setup({ isProduction });
    await open(e, 'R01_INVITE');
    e.facts.recipientRow = { ...e.facts.recipientRow!, ...patch };
    await e.fire.execute(dueId(e, 'C0', 'EMAIL'));
    expect(e.repo.step('C0', 'EMAIL')).toMatchObject({ status: 'SKIPPED', skipReason: reason });
    expect(e.email.sent).toHaveLength(0);
  });

  it('desinteresse < 30 d bloqueia o C0, mas não a R (a resposta ao próprio declínio)', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    e.repo.declinedAt = new Date(T0.getTime() - 86_400_000);
    await e.fire.execute(dueId(e, 'C0', 'WHATSAPP'));
    expect(e.repo.step('C0', 'WHATSAPP')).toMatchObject({ status: 'SKIPPED', skipReason: 'DECLINED_RECENTLY' });
    await e.handle.execute({ regua: 'R01_INVITE', workerId: W, jobPostingId: JOB, event: { type: 'DECLINED' } });
    await e.fire.execute(dueId(e, 'R', 'WHATSAPP'));
    expect(e.repo.step('R', 'WHATSAPP').status).toBe('QUEUED');
  });

  it('passo sem e-mail → SKIPPED/NO_EMAIL; sem segredo do link → SKIPPED/NO_LINK_SECRET (SUP-17)', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    e.facts.recipientRow = { ...e.facts.recipientRow!, email: null };
    await e.fire.execute(dueId(e, 'C0', 'EMAIL'));
    expect(e.repo.step('C0', 'EMAIL')).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_EMAIL' });
    e.facts.recipientRow = { ...e.facts.recipientRow!, email: 'worker.qa@example.test' };
    e.signer.secret = false;
    await e.fire.execute(dueId(e, 'C_L1', 'EMAIL'));
    expect(e.repo.step('C_L1', 'EMAIL')).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_LINK_SECRET' });
    expect(e.email.sent).toHaveLength(0);
  });

  it('SendGrid falha permanente → SKIPPED/EMAIL_FAILED e reportError só com o code (sem o texto do erro)', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    e.email.failWith = Object.assign(new Error('rejected worker.qa@example.test'), { code: 400 });
    await e.fire.execute(dueId(e, 'C0', 'EMAIL'));
    expect(e.repo.step('C0', 'EMAIL')).toMatchObject({ status: 'SKIPPED', skipReason: 'EMAIL_FAILED' });
    expect(e.reported).toHaveLength(1);
    expect(e.reported[0].err.message).toBe('400');
    expect(JSON.stringify(e.reported)).not.toContain('example.test');
  });

  it('SendGrid falha transitória (503 ou rede) relança: o passo segue SCHEDULED para a task re-tentar', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    e.email.failWith = Object.assign(new Error('unavailable'), { code: 503 });
    await expect(e.fire.execute(dueId(e, 'C0', 'EMAIL'))).rejects.toThrow('unavailable');
    expect(e.repo.step('C0', 'EMAIL').status).toBe('SCHEDULED');
    expect(e.reported).toHaveLength(0);
  });

  it('instância encerrada → CANCELLED, sem envio', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    await e.repo.endInstance(e.repo.instances[0].id, 'STOPPED_BY_EVENT', T0);
    const r = await e.fire.execute(dueId(e, 'C0', 'WHATSAPP'));
    expect(r.outcome).toBe('CANCELLED');
    expect(e.repo.step('C0', 'WHATSAPP').status).toBe('CANCELLED');
    expect(e.outbox.rows).toHaveLength(0);
  });

  it('22 h em Buenos Aires: não envia, reagenda o MESMO passo para as 8 h e agenda a task nova', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    e.clock.current = new Date('2026-12-18T01:00:00Z'); // 22:00 BA
    const id = e.repo.step('C0', 'WHATSAPP').id;
    const r = await e.fire.execute(id);
    const due = new Date('2026-12-18T11:00:00Z'); // 08:00 BA
    expect(r.outcome).toBe('RESCHEDULED');
    expect(e.repo.step('C0', 'WHATSAPP')).toMatchObject({ status: 'SCHEDULED', dueAt: due });
    expect(e.scheduler.scheduled.at(-1)).toEqual({ stepId: id, dueAt: due });
    expect(e.outbox.rows).toHaveLength(0);
  });

  it('S4 15 min segue o horário do encuadre, não a janela 8–21 h (DF-10)', async () => {
    const e = setup();
    await open(e, 'R04_ENCUADRE');
    await e.handle.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB, event: { type: 'VERDICT', verdict: 'QUALIFIED', slots: SLOTS } });
    await e.handle.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB, event: { type: 'SLOT_PICKED', choice: 1 } });
    const id = e.repo.step('S4_15M', 'WHATSAPP').id;
    e.clock.current = new Date('2026-12-22T01:45:00Z'); // 22:45 BA, fora da janela
    expect((await e.fire.execute(id)).outcome).toBe('SENT');
  });

  it('passo TIMER vira FIRED e nunca chama outbox nem sender (SUP-22); o sinal da máquina é aberto', async () => {
    const e = setup();
    await open(e, 'R03_PRESCREENING');
    const id = dueId(e, 'P_SIG_24H', 'TIMER');
    const r = await e.fire.execute(id);
    expect(r.outcome).toBe('FIRED');
    expect(e.repo.step('P_SIG_24H', 'TIMER').status).toBe('FIRED');
    expect(e.repo.signals.map((s) => s.kind)).toEqual(['CALL_PRESCREENING']);
    expect(e.outbox.rows).toHaveLength(0);
    expect(e.email.sent).toHaveLength(0);
    expect(e.composer.inputs).toHaveLength(0);
  });

  it('T3 (TIMER da R02) abre CALL_PROFILE e agenda o F; o fim só vem quando o F sai nos dois meios', async () => {
    const e = setup();
    await open(e, 'R02_PENDING_PROFILE', null);
    await e.fire.execute(dueId(e, 'T3', 'TIMER'));
    expect(e.repo.signals.map((s) => s.kind)).toEqual(['CALL_PROFILE']);
    await e.fire.execute(dueId(e, 'F', 'WHATSAPP'));
    expect(e.repo.instances[0].endedAt).toBeNull(); // o F de e-mail ainda vai sair
    await e.fire.execute(dueId(e, 'F', 'EMAIL'));
    expect(e.repo.instances[0]).toMatchObject({ endReason: 'SEQUENCE_FINISHED' });
    expect(e.email.sent).toHaveLength(1);
  });

  it('C-E: a instância só encerra depois do último meio sair, e o e-mail não vira CANCELLED por isso', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    await e.fire.execute(dueId(e, 'C_E', 'WHATSAPP'));
    expect(e.repo.instances[0].endedAt).toBeNull();
    await e.fire.execute(dueId(e, 'C_E', 'EMAIL'));
    expect(e.repo.step('C_E', 'EMAIL').status).toBe('QUEUED');
    expect(e.repo.instances[0]).toMatchObject({ endReason: 'SEQUENCE_FINISHED' });
  });

  it('worker inexistente → SKIPPED/WORKER_NOT_FOUND; catálogo sem texto → SKIPPED/NO_TEMPLATE', async () => {
    const e = setup();
    await open(e, 'R01_INVITE');
    e.facts.recipientRow = null;
    await e.fire.execute(dueId(e, 'C0', 'WHATSAPP'));
    expect(e.repo.step('C0', 'WHATSAPP')).toMatchObject({ status: 'SKIPPED', skipReason: 'WORKER_NOT_FOUND' });
    e.facts.recipientRow = { country: 'AR', hasLink: true, optedOut: false, isTest: false, email: null };
    e.composer.compose = async () => null;
    await e.fire.execute(dueId(e, 'C_L1', 'WHATSAPP'));
    expect(e.repo.step('C_L1', 'WHATSAPP')).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_TEMPLATE' });
  });
});

describe('FireStepUseCase: marketing limit per person (spec 136)', () => {
  const fireStep = async (e: Env, regua: ReguaKind, code: Parameters<Env['repo']['step']>[0], medium: 'WHATSAPP' | 'EMAIL') => {
    await open(e, regua);
    const [step] = await e.repo.scheduleSteps(e.repo.instances[0].id, [{ stepCode: code, medium, variant: 'NONE', dueAt: T0 }]);
    step.dueAt = T0;
    return { step, result: await e.fire.execute(step.id) };
  };

  it('at the limit the WhatsApp is SKIPPED/PERSON_LIMIT with nothing in the outbox, and the e-mail of the same step goes out', async () => {
    const e = setup();
    e.facts.category = 'MARKETING';
    e.facts.usage = { last24h: 3, metaLimited: false };
    const wa = await fireStep(e, 'R03_PRESCREENING', 'P_L1', 'WHATSAPP');
    expect(wa.result).toEqual({ outcome: 'SKIPPED', skipReason: 'PERSON_LIMIT' });
    expect(wa.step.skipReason).toBe('PERSON_LIMIT');
    expect(e.outbox.rows).toHaveLength(0);
    const mail = await fireStep(e, 'R03_PRESCREENING', 'P_L1', 'EMAIL');
    expect(mail.result.outcome).toBe('SENT');
    expect(e.email.sent).toHaveLength(1);
  });

  it('below the limit it is sent', async () => {
    const e = setup();
    e.facts.category = 'MARKETING';
    e.facts.usage = { last24h: 2, metaLimited: false };
    expect((await fireStep(e, 'R03_PRESCREENING', 'P_L1', 'WHATSAPP')).result.outcome).toBe('SENT');
    expect(e.outbox.rows).toHaveLength(1);
  });

  it('after a refusal by Meta the WhatsApp is SKIPPED/META_LIMIT', async () => {
    const e = setup();
    e.facts.category = 'MARKETING';
    e.facts.usage = { last24h: 0, metaLimited: true };
    expect((await fireStep(e, 'R03_PRESCREENING', 'P_L1', 'WHATSAPP')).result).toEqual({ outcome: 'SKIPPED', skipReason: 'META_LIMIT' });
  });

  it('a skipped last step still ends the sequence', async () => {
    const e = setup();
    e.facts.category = 'MARKETING';
    e.facts.usage = { last24h: 3, metaLimited: false };
    await open(e, 'R01_INVITE');
    e.clock.current = e.repo.step('C_E', 'EMAIL').dueAt;
    await fireAll(e, 'C_E');
    expect(e.repo.step('C_E', 'WHATSAPP').skipReason).toBe('PERSON_LIMIT');
    expect(e.repo.instances[0].endReason).toBe('SEQUENCE_FINISHED');
  });

  it.each([['R03_PRESCREENING', 'P0', 'UTILITY'], ['R04_ENCUADRE', 'S4_24H', 'MARKETING'], ['R01_INVITE', 'C_L2_YES', 'MARKETING']] as const)(
    '%s %s (%s) goes out with the person at the limit', async (regua, code, category) => {
      const e = setup();
      e.facts.category = category;
      e.facts.usage = { last24h: 9, metaLimited: true };
      expect((await fireStep(e, regua, code, 'WHATSAPP')).result.outcome).toBe('SENT');
    });
});

describe('R03 re-reads whether the person still owes the questionnaire', () => {
  it('does not open for who no longer owes it: no instance, no step, no task', async () => {
    const e = setup();
    e.facts.owes = false;
    expect(await open(e, 'R03_PRESCREENING')).toEqual({ opened: false });
    expect(e.repo.instances).toHaveLength(0);
    expect(e.scheduler.scheduled).toHaveLength(0);
  });

  it.each([['P0', 'WHATSAPP'], ['P_L1', 'EMAIL'], ['P_E', 'WHATSAPP'], ['P_SIG_24H', 'TIMER']] as const)(
    '%s %s: sends nothing, cancels the rest and ends the sequence', async (code, medium) => {
      const e = setup();
      await open(e, 'R03_PRESCREENING');
      e.facts.owes = false;
      expect(await e.fire.execute(dueId(e, code, medium))).toEqual({ outcome: 'CANCELLED' });
      expect([e.outbox.rows.length, e.email.sent.length, e.repo.signals.length]).toEqual([0, 0, 0]);
      expect(e.repo.steps.every((s) => s.status === 'CANCELLED')).toBe(true);
      expect(e.scheduler.cancelled).toHaveLength(e.repo.steps.length);
      expect(e.repo.instances[0].endReason).toBe('STOPPED_BY_EVENT');
    });

  it('the OK still goes out: it is the answer to who has just finished', async () => {
    const e = setup();
    await open(e, 'R03_PRESCREENING');
    await e.handle.execute({ regua: 'R03_PRESCREENING', workerId: W, jobPostingId: JOB, event: { type: 'COMPLETED' } });
    e.facts.owes = false;
    expect((await e.fire.execute(dueId(e, 'OK', 'WHATSAPP'))).outcome).toBe('SENT');
  });

  it('completed before the P0 fired (at night both wait for 8 h): the P0 is cancelled and the OK still goes out in both media', async () => {
    const e = setup();
    await open(e, 'R03_PRESCREENING');
    await e.handle.execute({ regua: 'R03_PRESCREENING', workerId: W, jobPostingId: JOB, event: { type: 'COMPLETED' } });
    e.facts.owes = false;
    expect(await e.fire.execute(dueId(e, 'P0', 'WHATSAPP'))).toEqual({ outcome: 'CANCELLED' });
    expect(e.repo.step('P0', 'EMAIL').status).toBe('CANCELLED');
    expect((await e.fire.execute(dueId(e, 'OK', 'WHATSAPP'))).outcome).toBe('SENT');
    expect((await e.fire.execute(dueId(e, 'OK', 'EMAIL'))).outcome).toBe('SENT');
    expect([e.outbox.rows.length, e.email.sent.length]).toEqual([1, 1]);
    expect(e.repo.instances[0].endReason).toBe('SEQUENCE_FINISHED');
  });

  it('the other sequences do not depend on it', async () => {
    const e = setup();
    e.facts.owes = false;
    expect((await open(e, 'R04_ENCUADRE')).opened).toBe(true);
    expect((await e.fire.execute(dueId(e, 'S0', 'WHATSAPP'))).outcome).toBe('SENT');
  });
});
