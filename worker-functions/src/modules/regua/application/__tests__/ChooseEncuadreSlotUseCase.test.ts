// T057 (spec 123, DF-15, SUP-20/23/24): escolha de horário do encuadre, com repositório e agenda em memória.
// Zero rede, zero Calendar/Meet real; dados inventados.
import { ChooseEncuadreSlotUseCase } from '../ChooseEncuadreSlotUseCase';
import { HandleReguaEventUseCase } from '../HandleReguaEventUseCase';
import { OpenReguaUseCase } from '../OpenReguaUseCase';
import type { EncuadreSlots } from '../replyPorts';
import { FakeClock, FakeFacts, FakeScheduler, InMemoryReguaRepository } from './reguaFakes';

const W = 'worker-qa-1';
const JOB = 'job-qa-1';
const T0 = new Date('2026-12-17T15:00:00Z'); // 12:00 em Buenos Aires: dentro da janela 8–21 h
const at = (day: number, hour: number): Date => new Date(Date.UTC(2026, 11, day, hour));
const OFFERED = [at(21, 13), at(21, 15), at(22, 13)];
const NEW_OFFER = [at(22, 15), at(23, 13), at(23, 15)];

class EmailRejected extends Error {}

function setup() {
  const repo = new InMemoryReguaRepository();
  const base = { repo, scheduler: new FakeScheduler(), clock: new FakeClock(T0), facts: new FakeFacts() };
  const events = new HandleReguaEventUseCase(base);
  const booked: { jobPostingId: string; workerId: string; startsAt: Date }[] = [];
  const gateway = {
    result: 'BOOKED' as 'BOOKED' | 'TAKEN' | 'THROW',
    free: NEW_OFFER,
    async freeSlots() { return this.free; },
    async book(i: { jobPostingId: string; workerId: string; startsAt: Date }) {
      if (this.result === 'THROW') throw new EmailRejected('rejeitado: at.ficticio@example.test');
      if (this.result === 'BOOKED') booked.push(i);
      return this.result;
    },
  };
  const slots: EncuadreSlots = gateway; // a porta é a única fronteira que o caso de uso enxerga
  const reported: [Error, Record<string, string>][] = [];
  const choose = new ChooseEncuadreSlotUseCase({ repo, slots, events, reportError: (err, ctx) => void reported.push([err, ctx]) });
  return { repo, booked, gateway, choose, events, reported, open: new OpenReguaUseCase(base) };
}
type Env = ReturnType<typeof setup>;

/** R04 aberta e S2 oferecido (3 horários gravados no passo). */
async function offered(e: Env) {
  await e.open.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB });
  await e.events.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB, event: { type: 'VERDICT', verdict: 'QUALIFIED', slots: OFFERED } });
  return e.repo.instances[0];
}
const scheduled = (e: Env, code: string) => e.repo.steps.filter((s) => s.stepCode === code && s.status === 'SCHEDULED');

describe('ChooseEncuadreSlotUseCase — escolha do horário (R04)', () => {
  it('escolha 2 reserva o horário GRAVADO no passo (SUP-24) e agenda S3 + S4 24 h/15 min; cancela S2R e S2_END', async () => {
    const e = setup();
    const instance = await offered(e);
    expect(await e.choose.pick(instance, 2)).toBe(true);
    expect(e.booked).toEqual([{ jobPostingId: JOB, workerId: W, startsAt: OFFERED[1] }]);
    expect(scheduled(e, 'S3')).toHaveLength(2);
    expect(scheduled(e, 'S4_24H')).toHaveLength(2);
    expect(scheduled(e, 'S4_15M')).toHaveLength(2);
    expect(scheduled(e, 'S2R')).toHaveLength(0);
    expect(scheduled(e, 'S2_END')).toHaveLength(0);
  });

  it('horário tomado: não agenda S3 e reoferece 3 novos (S2_RE com offered_slots dos novos)', async () => {
    const e = setup();
    const instance = await offered(e);
    e.gateway.result = 'TAKEN';
    await e.choose.pick(instance, 2);
    expect(e.repo.has('S3')).toBe(false);
    const reoffer = e.repo.steps.filter((s) => s.stepCode === 'S2_RE');
    expect(reoffer.map((s) => s.medium).sort()).toEqual(['EMAIL', 'WHATSAPP']);
    expect(reoffer[0].offeredSlots).toEqual(NEW_OFFER);
  });

  it('link do e-mail com a reserva QUEBRANDO: FAILED, nada reservado, cai no S2_RE (saída do horário tomado); log só com o nome da classe', async () => {
    const e = setup();
    const instance = await offered(e);
    e.gateway.result = 'THROW';
    expect(await e.choose.pickOrReoffer(instance, 2)).toBe('FAILED');
    expect(e.booked).toEqual([]);
    expect(e.repo.has('S3')).toBe(false);
    expect(e.repo.steps.filter((s) => s.stepCode === 'S2_RE')[0].offeredSlots).toEqual(NEW_OFFER);
    expect(e.reported.map(([err, ctx]) => [err.name, err.message, ctx])).toEqual([
      ['ReguaSlotBookFailed', 'EmailRejected', { source: 'ChooseEncuadreSlotUseCase:book', instanceId: instance.id }],
    ]);
  });

  it('WhatsApp (pick) com a reserva quebrando: o mesmo do link do e-mail — nada reservado, cai no S2_RE, log só com o nome da classe', async () => {
    const e = setup();
    const instance = await offered(e);
    e.gateway.result = 'THROW';
    expect(await e.choose.pick(instance, 2)).toBe(true);
    expect(e.booked).toEqual([]);
    expect(e.repo.has('S3')).toBe(false);
    expect(e.repo.steps.filter((s) => s.stepCode === 'S2_RE')[0].offeredSlots).toEqual(NEW_OFFER);
    expect(e.reported.map(([err, ctx]) => [err.name, err.message, ctx])).toEqual([
      ['ReguaSlotBookFailed', 'EmailRejected', { source: 'ChooseEncuadreSlotUseCase:book', instanceId: instance.id }],
    ]);
  });

  it('2º horário tomado na reoferta (SUP-23): sem nova mensagem, abre VALIDATE_SHIFTS', async () => {
    const e = setup();
    const instance = await offered(e);
    e.gateway.result = 'TAKEN';
    await e.choose.pick(instance, 1);
    await e.choose.pick(instance, 3);
    expect(e.repo.steps.filter((s) => s.stepCode === 'S2_RE')).toHaveLength(2); // só os 2 meios da 1ª reoferta
    expect(await e.repo.signalKinds(instance.id)).toContain('VALIDATE_SHIFTS');
  });

  it('a escolha após a reoferta lê os horários da REOFERTA, não os do S2', async () => {
    const e = setup();
    const instance = await offered(e);
    e.gateway.result = 'TAKEN';
    await e.choose.pick(instance, 1);
    e.gateway.result = 'BOOKED';
    await e.choose.pick(instance, 3);
    expect(e.booked).toEqual([{ jobPostingId: JOB, workerId: W, startsAt: NEW_OFFER[2] }]);
  });

  it('segunda entrega da mesma escolha não reserva de novo (a instância já confirmou)', async () => {
    const e = setup();
    const instance = await offered(e);
    expect(await e.choose.pick(instance, 2)).toBe(true);
    expect(await e.choose.pick(instance, 2)).toBe(false); // nada a escolher: o link do e-mail responde "já estava registrado"
    expect(e.booked).toHaveLength(1);
  });

  it('sem oferta gravada (R04 ainda no S0): não reserva nada', async () => {
    const e = setup();
    await e.open.execute({ regua: 'R04_ENCUADRE', workerId: W, jobPostingId: JOB });
    expect(await e.choose.pick(e.repo.instances[0], 1)).toBe(false);
    expect(e.booked).toHaveLength(0);
    expect(e.repo.has('S3')).toBe(false);
  });

  it('o recrutador some da agenda na reoferta (< 3 livres): S2_RE nasce SKIPPED/NO_FREE_SLOTS e abre o sinal', async () => {
    const e = setup();
    const instance = await offered(e);
    e.gateway.result = 'TAKEN';
    e.gateway.free = [at(22, 15)];
    await e.choose.pick(instance, 1);
    expect(e.repo.steps.filter((s) => s.stepCode === 'S2_RE').map((s) => [s.status, s.skipReason])).toEqual([
      ['SKIPPED', 'NO_FREE_SLOTS'], ['SKIPPED', 'NO_FREE_SLOTS'],
    ]);
    expect(await e.repo.signalKinds(instance.id)).toContain('VALIDATE_SHIFTS');
  });

  it('falha ao criar o evento: nada reservado, S3 não agenda, cai no S2_RE', async () => {
    const e = setup();
    const instance = await offered(e);
    e.gateway.book = async () => { throw new Error('calendar indisponivel'); };
    expect(await e.choose.pick(instance, 2)).toBe(true);
    expect(e.repo.has('S3')).toBe(false);
    expect(e.repo.has('S2_RE')).toBe(true);
  });
});
