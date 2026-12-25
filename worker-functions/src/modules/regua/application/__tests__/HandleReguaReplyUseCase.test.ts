// T055 (spec 123, DF-11/DF-12, SUP-16): respostas do prestador à régua, com repositório/localizador/decliner em memória.
// Zero rede, zero canal real; dados inventados.
import { HandleReguaEventUseCase } from '../HandleReguaEventUseCase';
import { HandleReguaReplyUseCase } from '../HandleReguaReplyUseCase';
import { OpenReguaUseCase } from '../OpenReguaUseCase';
import type { DeclineResult, ReguaReplyLocator, ReguaStepRef } from '../replyPorts';
import type { ReguaKind, StepCode } from '../../domain/types';
import { FakeClock, FakeFacts, FakeScheduler, InMemoryReguaRepository } from './reguaFakes';

const W = 'worker-qa-1';
const JOB = 'job-qa-1';
const PHONE = '+5491100000001';
const T0 = new Date('2026-12-17T15:00:00Z'); // 12:00 em Buenos Aires: dentro da janela 8–21 h

function setup(opts: { withSlots?: boolean } = {}) {
  const repo = new InMemoryReguaRepository();
  const scheduler = new FakeScheduler();
  const base = { repo, scheduler, clock: new FakeClock(T0), facts: new FakeFacts() };
  const bySid = new Map<string, ReguaStepRef>();
  const locatorCalls = { bySid: 0, byPhone: 0 };
  const buttons = new Map<string, { label: string; payload: string }[]>(); // stepId → botões do template com que o passo saiu
  const locator: ReguaReplyLocator = {
    async bySid(sid) { locatorCalls.bySid++; return bySid.get(sid) ?? null; },
    async awaitingByPhone(phone) {
      locatorCalls.byPhone++;
      if (phone !== PHONE) return [];
      const open = repo.instances.filter((i) => !i.endedAt && i.workerId === W).reverse();
      return open.flatMap((i) => repo.steps
        .filter((s) => s.instanceId === i.id && s.medium === 'WHATSAPP' && s.status === 'QUEUED')
        .map((s): ReguaStepRef => ({ stepId: s.id, instanceId: i.id, stepCode: s.stepCode })));
    },
    async buttonsOf(stepId) { return buttons.get(stepId) ?? []; },
  };
  const declines: [string, string][] = [];
  const decliner = {
    result: 'DECLINED' as DeclineResult,
    async decline(workerId: string, jobPostingId: string) { declines.push([workerId, jobPostingId]); return this.result; },
  };
  const picks: [string, number][] = [];
  const slots = opts.withSlots ? {
    async pick(i: { id: string }, n: 1 | 2 | 3) { picks.push([i.id, n]); return true; },
    async pickOrReoffer(i: { id: string }, n: 1 | 2 | 3) { picks.push([i.id, n]); return 'DONE' as const; },
  } : undefined;
  const reply = new HandleReguaReplyUseCase({ repo, locator, events: new HandleReguaEventUseCase(base), decliner, slots });
  return { repo, scheduler, locator, locatorCalls, buttons, bySid, declines, decliner, picks, reply, open: new OpenReguaUseCase(base) };
}
type Env = ReturnType<typeof setup>;

/** Abre a régua e faz o passo `code` (WhatsApp) "sair": QUEUED, com o SID que a Twilio devolveu. */
async function sent(e: Env, regua: ReguaKind, code: StepCode, sid: string, jobPostingId: string | null = JOB): Promise<ReguaStepRef> {
  if (!e.repo.instances.some((i) => i.regua === regua && !i.endedAt)) await e.open.execute({ regua, workerId: W, jobPostingId });
  const inst = e.repo.instances.find((i) => i.regua === regua)!;
  const [row] = await e.repo.scheduleSteps(inst.id, [{ stepCode: code, medium: 'WHATSAPP', variant: 'NONE', dueAt: T0 }]);
  await e.repo.markQueued(row.id, { outboxId: `outbox-${sid}` });
  const ref = { stepId: row.id, instanceId: inst.id, stepCode: code };
  e.bySid.set(sid, ref);
  return ref;
}
const msg = (o: Partial<{ buttonPayload: string; body: string; originalSid: string; phone: string }>) =>
  ({ phone: PHONE, buttonPayload: '', body: '', originalSid: '', ...o });
const scheduled = (e: Env, code: StepCode) => e.repo.steps.filter((s) => s.stepCode === code && s.status === 'SCHEDULED');

describe('HandleReguaReplyUseCase — convite (R01)', () => {
  it('DECLINE pelo SID do C0: declina a candidatura, cancela a sequência e agenda a R nos 2 meios', async () => {
    const e = setup();
    await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    const out = await e.reply.execute(msg({ buttonPayload: 'REGUA_DECLINE', originalSid: 'SM-c0' }));
    expect(out).toBe('CONSUMED');
    expect(e.declines).toEqual([[W, JOB]]);
    expect(scheduled(e, 'R').map((s) => s.medium).sort()).toEqual(['EMAIL', 'WHATSAPP']);
    expect(scheduled(e, 'C_L1')).toHaveLength(0);
    expect(scheduled(e, 'C_E')).toHaveLength(0);
  });

  it('DECLINE quando a candidatura não está mais INVITED: consome e não agenda R', async () => {
    const e = setup();
    e.decliner.result = 'NOT_INVITED';
    await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_DECLINE', originalSid: 'SM-c0' }))).toBe('CONSUMED');
    expect(e.repo.has('R')).toBe(false);
  });

  it('DECLINE sem SID cai no fallback: instância aberta mais recente do telefone', async () => {
    const e = setup();
    await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_DECLINE' }))).toBe('CONSUMED');
    expect(e.declines).toHaveLength(1);
    expect(e.locatorCalls.byPhone).toBe(1);
  });

  it('DECLINE com SID que não casa também usa o fallback', async () => {
    const e = setup();
    await sent(e, 'R01_INVITE', 'C_L1', 'SM-l1');
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_DECLINE', originalSid: 'SM-desconhecido' }))).toBe('CONSUMED');
    expect(e.declines).toHaveLength(1);
  });

  it('APPLY no C0 e YES no C-L2 agendam o passo com o link (C_L2_YES) e não declinam', async () => {
    for (const [code, payload] of [['C0', 'REGUA_APPLY'], ['C_L2', 'REGUA_YES']] as const) {
      const e = setup();
      await sent(e, 'R01_INVITE', code, 'SM-x');
      expect(await e.reply.execute(msg({ buttonPayload: payload, originalSid: 'SM-x' }))).toBe('CONSUMED');
      expect(scheduled(e, 'C_L2_YES')).toHaveLength(1);
      expect(e.declines).toHaveLength(0);
    }
  });

  it('botão que o passo respondido não oferece (APPLY no C-E) não é da régua', async () => {
    const e = setup();
    await sent(e, 'R01_INVITE', 'C_E', 'SM-ce');
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_APPLY', originalSid: 'SM-ce' }))).toBe('NOT_MINE');
    expect(e.repo.has('C_L2_YES')).toBe(false);
  });

  it('APPLY com a instância já encerrada: consome sem agendar nada', async () => {
    const e = setup();
    const ref = await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    await e.repo.endInstance(ref.instanceId, 'STOPPED_BY_EVENT', T0);
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_APPLY', originalSid: 'SM-c0' }))).toBe('CONSUMED');
    expect(e.repo.has('C_L2_YES')).toBe(false);
  });

  it('motivo por botão grava em invite_decline_reasons mesmo com a instância já encerrada pela R', async () => {
    const e = setup();
    const ref = await sent(e, 'R01_INVITE', 'R', 'SM-r');
    await e.repo.endInstance(ref.instanceId, 'STOPPED_BY_EVENT', T0);
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_REASON_DISTANCIA', originalSid: 'SM-r' }))).toBe('CONSUMED');
    expect(e.repo.declineReasons).toEqual([{ workerId: W, jobPostingId: JOB, reason: 'DISTANCIA' }]);
  });

  it('dígito 1–4 digitado em resposta à R vira o motivo; 5 e texto livre não', async () => {
    const e = setup();
    await sent(e, 'R01_INVITE', 'R', 'SM-r');
    expect(await e.reply.execute(msg({ body: ' 3 ', originalSid: 'SM-r' }))).toBe('CONSUMED');
    expect(e.repo.declineReasons.map((r) => r.reason)).toEqual(['PERFIL_PACIENTE']);
    expect(await e.reply.execute(msg({ body: '5', originalSid: 'SM-r' }))).toBe('NOT_MINE');
    expect(await e.reply.execute(msg({ body: 'ficou longe', originalSid: 'SM-r' }))).toBe('NOT_MINE');
    expect(e.repo.declineReasons).toHaveLength(1);
  });
});

describe('HandleReguaReplyUseCase — não é da régua', () => {
  it('texto livre e dígito sem instância esperando: NOT_MINE', async () => {
    const e = setup();
    expect(await e.reply.execute(msg({ body: 'hola, tengo una duda' }))).toBe('NOT_MINE');
    expect(await e.reply.execute(msg({ body: '2' }))).toBe('NOT_MINE');
  });

  it('mensagem vazia nem consulta o banco', async () => {
    const e = setup();
    await e.reply.execute(msg({ body: '  ', originalSid: 'SM-x' }));
    expect(e.locatorCalls).toEqual({ bySid: 0, byPhone: 0 });
  });

  it('título do botão sem payload (Chatwoot/Luz): casa com os botões do passo esperando, sem acento nem caixa', async () => {
    const e = setup();
    const ref = await sent(e, 'R01_INVITE', 'C0', 'SM-t1');
    e.buttons.set(ref.stepId, [{ label: 'Quiero postularme', payload: 'REGUA_APPLY' }, { label: 'Declinar', payload: 'REGUA_DECLINE' }]);
    expect(await e.reply.execute(msg({ body: 'hola' }))).toBe('NOT_MINE');
    expect(e.declines).toEqual([]);
    expect(await e.reply.execute(msg({ body: ' DECLINAR ' }))).toBe('CONSUMED');
    expect(e.declines).toEqual([[W, JOB]]);
  });

  it('título de botão que não é da régua (ex.: baixa) ou que o passo não oferece: NOT_MINE', async () => {
    const e = setup();
    const ref = await sent(e, 'R01_INVITE', 'C_E', 'SM-t2');
    e.buttons.set(ref.stepId, [{ label: 'No recibir más', payload: 'optout' }, { label: 'Ver la vacante', payload: 'REGUA_APPLY' }]);
    expect(await e.reply.execute(msg({ body: 'No recibir más' }))).toBe('NOT_MINE');
    expect(await e.reply.execute(msg({ body: 'Ver la vacante' }))).toBe('NOT_MINE'); // C-E não oferece APPLY
  });

  it('dígito em resposta a passo que não espera escolha (C0) é conversa: NOT_MINE', async () => {
    const e = setup();
    await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    expect(await e.reply.execute(msg({ body: '2', originalSid: 'SM-c0' }))).toBe('NOT_MINE');
    expect(e.repo.declineReasons).toHaveLength(0);
  });

  it('botão REGUA_* desconhecido: NOT_MINE', async () => {
    const e = setup();
    await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_OUTRA_COISA', originalSid: 'SM-c0' }))).toBe('NOT_MINE');
  });
});

describe('HandleReguaReplyUseCase — escolha de horário (R04)', () => {
  it('dígito 1–3 com S2 esperando escolha chama a porta de horários (T057) e consome', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S2', 'SM-s2', null);
    expect(await e.reply.execute(msg({ body: '2' }))).toBe('CONSUMED');
    expect(e.picks).toEqual([[ref.instanceId, 2]]);
  });

  it('botão REGUA_SLOT_3 pelo SID do S4b chama a porta', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S4B', 'SM-s4b', null);
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_SLOT_3', originalSid: 'SM-s4b' }))).toBe('CONSUMED');
    expect(e.picks).toEqual([[ref.instanceId, 3]]);
  });

  it('dígito 4 numa escolha de 3 horários é conversa: NOT_MINE', async () => {
    const e = setup({ withSlots: true });
    await sent(e, 'R04_ENCUADRE', 'S2', 'SM-s2', null);
    expect(await e.reply.execute(msg({ body: '4' }))).toBe('NOT_MINE');
    expect(e.picks).toHaveLength(0);
  });

  it('sem a porta de horários ligada, a escolha não é consumida (nada a fingir antes da T057)', async () => {
    const e = setup();
    await sent(e, 'R04_ENCUADRE', 'S2', 'SM-s2', null);
    expect(await e.reply.execute(msg({ body: '1' }))).toBe('NOT_MINE');
  });
});

describe('HandleReguaReplyUseCase — "não tenho mais interesse" do S4b (R04, DF-11)', () => {
  it('REGUA_NO_INTEREST pelo SID do S4b encerra a R04 sem nova oferta e sem tocar na candidatura', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S4B', 'SM-s4b', null);
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_NO_INTEREST', originalSid: 'SM-s4b' }))).toBe('CONSUMED');
    const inst = (await e.repo.getInstance(ref.instanceId))!;
    expect(inst.endReason).toBe('STOPPED_BY_EVENT');
    expect(inst.endedAt).not.toBeNull();
    expect(e.picks).toHaveLength(0);
    expect(e.declines).toHaveLength(0);
    expect(e.repo.steps.filter((s) => ['S2', 'S2_RE', 'S4B'].includes(s.stepCode) && s.status === 'SCHEDULED')).toHaveLength(0);
  });

  it('REGUA_NO_INTEREST num passo que não oferece essa resposta (S2) é conversa: NOT_MINE e a R04 segue aberta', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S2', 'SM-s2', null);
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_NO_INTEREST', originalSid: 'SM-s2' }))).toBe('NOT_MINE');
    expect((await e.repo.getInstance(ref.instanceId))!.endedAt).toBeNull();
  });

  it('REGUA_NO_INTEREST com a instância já encerrada: consome sem efeito', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S4B', 'SM-s4b', null);
    await e.repo.endInstance(ref.instanceId, 'SEQUENCE_FINISHED', T0);
    expect(await e.reply.execute(msg({ buttonPayload: 'REGUA_NO_INTEREST', originalSid: 'SM-s4b' }))).toBe('CONSUMED');
    expect((await e.repo.getInstance(ref.instanceId))!.endReason).toBe('SEQUENCE_FINISHED');
  });

  it('link "Não tenho mais interesse" do e-mail do S4b: encerra a R04 (DONE); 2º clique ALREADY', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S4B', 'SM-s4b', null);
    expect(await e.reply.declineByStep(ref.stepId)).toBe('DONE');
    expect((await e.repo.getInstance(ref.instanceId))!.endReason).toBe('STOPPED_BY_EVENT');
    expect(await e.reply.declineByStep(ref.stepId)).toBe('ALREADY');
    expect(e.declines).toHaveLength(0);
  });

  it('link declinar num passo de R04 que não é o S4b segue GONE (nada a declinar)', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S2', 'SM-s2', null);
    expect(await e.reply.declineByStep(ref.stepId)).toBe('GONE');
    expect((await e.repo.getInstance(ref.instanceId))!.endedAt).toBeNull();
  });
});

describe('HandleReguaReplyUseCase.declineByStep — link do e-mail (DF-21)', () => {
  it('passo da R01 aberta: declina e agenda a R', async () => {
    const e = setup();
    const ref = await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    expect(await e.reply.declineByStep(ref.stepId)).toBe('DONE');
    expect(e.declines).toEqual([[W, JOB]]);
    expect(scheduled(e, 'R')).toHaveLength(2);
  });

  it('segunda chamada (candidatura já não está INVITED): ALREADY e nenhuma R nova', async () => {
    const e = setup();
    const ref = await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    await e.reply.declineByStep(ref.stepId);
    e.decliner.result = 'NOT_INVITED';
    expect(await e.reply.declineByStep(ref.stepId)).toBe('ALREADY');
    expect(scheduled(e, 'R')).toHaveLength(2);
  });

  it('instância encerrada: ALREADY sem tocar na candidatura; passo inexistente: GONE', async () => {
    const e = setup();
    const ref = await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    await e.repo.endInstance(ref.instanceId, 'STOPPED_BY_EVENT', T0);
    expect(await e.reply.declineByStep(ref.stepId)).toBe('ALREADY');
    expect(e.declines).toHaveLength(0);
    expect(await e.reply.declineByStep('nao-existe')).toBe('GONE');
  });
});

describe('HandleReguaReplyUseCase.slotByStep — link do e-mail (DF-21, T057)', () => {
  it('passo do S2 numa R04 aberta: escolhe o horário pela mesma porta e responde DONE', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S2', 'SM-s2', null);
    expect(await e.reply.slotByStep(ref.stepId, 2)).toBe('DONE');
    expect(e.picks).toEqual([[ref.instanceId, 2]]);
  });

  it('nada a escolher (a porta devolve false): ALREADY; instância encerrada: ALREADY sem chamar a porta', async () => {
    const e = setup({ withSlots: true });
    const ref = await sent(e, 'R04_ENCUADRE', 'S2', 'SM-s2', null);
    await e.repo.endInstance(ref.instanceId, 'STOPPED_BY_EVENT', T0);
    expect(await e.reply.slotByStep(ref.stepId, 1)).toBe('ALREADY');
    expect(e.picks).toHaveLength(0);
  });

  it('passo inexistente: GONE; passo de outra régua ou porta desligada: UNAVAILABLE', async () => {
    const e = setup({ withSlots: true });
    expect(await e.reply.slotByStep('nao-existe', 1)).toBe('GONE');
    const r01 = await sent(e, 'R01_INVITE', 'C0', 'SM-c0');
    expect(await e.reply.slotByStep(r01.stepId, 1)).toBe('UNAVAILABLE');
    const off = setup();
    const ref = await sent(off, 'R04_ENCUADRE', 'S2', 'SM-s2', null);
    expect(await off.reply.slotByStep(ref.stepId, 1)).toBe('UNAVAILABLE');
  });
});
