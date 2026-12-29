import type { ReguaInstanceRow } from '@modules/regua/application/ports';
import { createReguaApplicationHandler, createReguaApplicationBlockedHandler, createReguaApplicationRejectedHandler } from '../ReguaApplicationHandler';

const META = { eventId: 'evt-1' };
const payload = (over: Record<string, unknown> = {}) => ({ applicationId: 'a-1', workerId: 'w-1', vacancyId: 'v-1', source: 'portal', ...over });

function build(complete: boolean | Error = true, opened = true) {
  const calls: string[] = [];
  const open = { execute: jest.fn(async (k: unknown) => { calls.push('open'); return { opened, instanceId: 'i-1', k }; }) };
  const handle = { execute: jest.fn(async () => { calls.push('handle'); return { applied: true }; }) };
  const registrationComplete = jest.fn(async () => { if (complete instanceof Error) throw complete; return complete; });
  return { calls, open, handle, registrationComplete, handler: createReguaApplicationHandler({ open, handle, registrationComplete }) };
}

describe('ReguaApplicationHandler (application.created → fecha R01, abre R02 ou R03)', () => {
  it('cadastro completo: fecha a R01 da vaga (APPLIED) e abre a R03 daquela vaga', async () => {
    const t = build(true);
    await t.handler(payload(), META);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R01_INVITE', event: { type: 'APPLIED' }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.open.execute).toHaveBeenCalledTimes(1);
    expect(t.open.execute).toHaveBeenCalledWith({ regua: 'R03_PRESCREENING', workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.calls).toEqual(['handle', 'open']);
  });

  it('cadastro incompleto: abre a R02 do worker (sem vaga na chave), não a R03', async () => {
    const t = build(false);
    await t.handler(payload({ source: 'kanban' }), META);
    expect(t.open.execute).toHaveBeenCalledTimes(1);
    expect(t.open.execute).toHaveBeenCalledWith({ regua: 'R02_PENDING_PROFILE', workerId: 'w-1', jobPostingId: null });
  });

  it('R02 já aberta (2ª vaga): o open devolve opened:false e o handler termina sem erro, sem passo novo', async () => {
    const t = build(false, false);
    await expect(t.handler(payload({ vacancyId: 'v-2' }), META)).resolves.toBeUndefined();
    expect(t.open.execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sem applicationId', { applicationId: undefined }],
    ['sem workerId', { workerId: '' }],
    ['sem vacancyId', { vacancyId: 7 }],
    ['source desconhecida', { source: 'whatsapp' }],
  ])('payload inválido (%s) lança e não toca a régua', async (_n, over) => {
    const t = build();
    await expect(t.handler(payload(over), META)).rejects.toThrow('application.created');
    expect(t.handle.execute).not.toHaveBeenCalled();
    expect(t.open.execute).not.toHaveBeenCalled();
  });

  it('completude indisponível NÃO vira "incompleto": propaga para o evento ser retentado (vazio ambíguo não é ausência)', async () => {
    const t = build(new Error('completude indisponível'));
    await expect(t.handler(payload(), META)).rejects.toThrow('completude indisponível');
    expect(t.open.execute).not.toHaveBeenCalled();
  });
});

describe('ReguaApplicationHandler (application.blocked → fecha R01, abre R02 do cadastro incompleto)', () => {
  const blocked = (over: Record<string, unknown> = {}) => ({ workerId: 'w-1', vacancyId: 'v-1', source: 'portal', ...over });
  function buildBlocked(complete: boolean | Error = false, opened = true) {
    const open = { execute: jest.fn(async () => ({ opened, instanceId: 'i-1' })) };
    const handle = { execute: jest.fn(async () => ({ applied: true })) };
    const registrationComplete = jest.fn(async () => { if (complete instanceof Error) throw complete; return complete; });
    return { open, handle, registrationComplete, handler: createReguaApplicationBlockedHandler({ open, handle, registrationComplete }) };
  }

  it('cadastro incompleto: R01 da vaga recebe APPLIED (para os lembretes de convite) e a R02 abre uma por worker', async () => {
    const t = buildBlocked(false);
    await t.handler(blocked(), META);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R01_INVITE', event: { type: 'APPLIED' }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.open.execute).toHaveBeenCalledTimes(1);
    expect(t.open.execute).toHaveBeenCalledWith({ regua: 'R02_PENDING_PROFILE', workerId: 'w-1', jobPostingId: null });
  });

  it('reentrega / nova tentativa com a R02 aberta: open devolve opened:false e o handler termina sem erro', async () => {
    const t = buildBlocked(false, false);
    await expect(t.handler(blocked(), META)).resolves.toBeUndefined();
    await expect(t.handler(blocked(), META)).resolves.toBeUndefined();
    expect(t.open.execute).toHaveBeenCalledTimes(2); // a unicidade é do banco (EXCLUDE), não do handler
    expect(t.open.execute).toHaveBeenNthCalledWith(2, { regua: 'R02_PENDING_PROFILE', workerId: 'w-1', jobPostingId: null });
  });

  it('cadastro já completo quando o evento é processado: não abre R02 velha (vai para a R03 da vaga, como application.created)', async () => {
    const t = buildBlocked(true);
    await t.handler(blocked(), META);
    expect(t.open.execute).toHaveBeenCalledWith({ regua: 'R03_PRESCREENING', workerId: 'w-1', jobPostingId: 'v-1' });
  });

  it.each([
    ['sem workerId', { workerId: '' }],
    ['sem vacancyId', { vacancyId: 7 }],
    ['source desconhecida', { source: 'whatsapp' }],
  ])('payload inválido (%s) lança e não toca a régua', async (_n, over) => {
    const t = buildBlocked();
    await expect(t.handler(blocked(over), META)).rejects.toThrow('application.blocked');
    expect(t.handle.execute).not.toHaveBeenCalled();
    expect(t.open.execute).not.toHaveBeenCalled();
  });

  it('completude indisponível propaga (não vira "incompleto")', async () => {
    const t = buildBlocked(new Error('completude indisponível'));
    await expect(t.handler(blocked(), META)).rejects.toThrow('completude indisponível');
    expect(t.open.execute).not.toHaveBeenCalled();
  });
});

describe('ReguaApplicationRejectedHandler (application.rejected → para a R03 da vaga)', () => {
  const run = (live = true) => {
    const handle = { execute: jest.fn(async () => ({ applied: live })) };
    const repo = { findOpenInstances: jest.fn(async () => (live ? [{ id: 'i-1' } as ReguaInstanceRow] : [])) };
    const next = { execute: jest.fn(async () => undefined) };
    return { handle, next, handler: createReguaApplicationRejectedHandler({ handle, next, repo }) };
  };

  it('rejeitada à mão: a R03 daquela vaga recebe STOPPED', async () => {
    const t = run();
    await t.handler({ applicationId: 'a-1', workerId: 'w-1', vacancyId: 'v-1' }, META);
    expect(t.handle.execute).toHaveBeenCalledTimes(1);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R03_PRESCREENING', event: { type: 'STOPPED' }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.next.execute).toHaveBeenCalledWith('w-1', 'v-1'); // spec 137: a vez passa para o próximo questionário
  });

  it('falha ao abrir a próxima: a atual segue viva, para o evento ser retentado inteiro', async () => {
    const t = run();
    t.next.execute.mockRejectedValueOnce(new Error('falha transitória'));
    await expect(t.handler({ applicationId: 'a-1', workerId: 'w-1', vacancyId: 'v-1' }, META)).rejects.toThrow('falha transitória');
    expect(t.handle.execute).not.toHaveBeenCalled();
  });

  it('sem R03 aberta (já ignorou tudo): a rejeição não começa outra sequência', async () => {
    const t = run(false);
    await t.handler({ applicationId: 'a-1', workerId: 'w-1', vacancyId: 'v-1' }, META);
    expect(t.next.execute).not.toHaveBeenCalled();
  });

  it.each([
    ['sem workerId', { applicationId: 'a-1', vacancyId: 'v-1' }],
    ['sem vacancyId', { applicationId: 'a-1', workerId: 'w-1' }],
  ])('payload inválido (%s) lança e não toca a régua', async (_n, p) => {
    const t = run();
    await expect(t.handler(p, META)).rejects.toThrow('Invalid application.rejected payload');
    expect(t.handle.execute).not.toHaveBeenCalled();
  });
});
