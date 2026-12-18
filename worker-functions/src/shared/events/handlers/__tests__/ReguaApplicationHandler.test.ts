import { createReguaApplicationHandler } from '../ReguaApplicationHandler';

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
