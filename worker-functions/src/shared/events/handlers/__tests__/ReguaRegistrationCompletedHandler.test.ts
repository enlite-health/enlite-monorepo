import { createReguaRegistrationCompletedHandler } from '../ReguaRegistrationCompletedHandler';

const META = { eventId: 'evt-1' };

function build(vacancies: string[] = ['v-1', 'v-2'], handleErr?: Error) {
  const calls: string[] = [];
  const handle = { execute: jest.fn(async () => { calls.push('handle'); if (handleErr) throw handleErr; return { applied: true }; }) };
  const open = { execute: jest.fn(async (k: { jobPostingId: string | null }) => { calls.push(`open:${k.jobPostingId}`); return { opened: true, instanceId: 'i' }; }) };
  const vac = { listPendingPrescreeningVacancies: jest.fn(async () => vacancies.map((jobPostingId) => ({ jobPostingId, title: 't' }))) };
  return { calls, handle, open, vac, handler: createReguaRegistrationCompletedHandler({ handle, open, vacancies: vac }) };
}

describe('ReguaRegistrationCompletedHandler (worker.registration_completed → fecha R02, abre R03 por vaga)', () => {
  it('entrega REGISTRATION_COMPLETED à R02 do AT (sem vaga na chave) ANTES de abrir as R03', async () => {
    const t = build();
    await t.handler({ workerId: 'w-1' }, META);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R02_PENDING_PROFILE', event: { type: 'REGISTRATION_COMPLETED' }, workerId: 'w-1', jobPostingId: null });
    expect(t.calls[0]).toBe('handle');
  });

  it('abre uma R03 em cada vaga do AT, na chave da vaga', async () => {
    const t = build(['v-1', 'v-2']);
    await t.handler({ workerId: 'w-1' }, META);
    expect(t.open.execute).toHaveBeenCalledTimes(2);
    expect(t.open.execute).toHaveBeenNthCalledWith(1, { regua: 'R03_PRESCREENING', workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.open.execute).toHaveBeenNthCalledWith(2, { regua: 'R03_PRESCREENING', workerId: 'w-1', jobPostingId: 'v-2' });
    expect(t.calls).toEqual(['handle', 'open:v-1', 'open:v-2']);
  });

  it('lê só as vagas com pré-seleção pendente (convite/aprovado/rejeitado não abrem R03)', async () => {
    const t = build(['v-1']);
    await t.handler({ workerId: 'w-1' }, META);
    expect(t.vac.listPendingPrescreeningVacancies).toHaveBeenCalledWith('w-1');
  });

  it('AT sem vaga: fecha a R02 e não abre nada', async () => {
    const t = build([]);
    await t.handler({ workerId: 'w-1' }, META);
    expect(t.handle.execute).toHaveBeenCalledTimes(1);
    expect(t.open.execute).not.toHaveBeenCalled();
  });

  it.each([['sem workerId', {}], ['workerId vazio', { workerId: '' }], ['workerId numérico', { workerId: 7 }]])(
    'payload inválido (%s) lança e não toca a régua', async (_n, payload) => {
      const t = build();
      await expect(t.handler(payload, META)).rejects.toThrow('worker.registration_completed');
      expect(t.handle.execute).not.toHaveBeenCalled();
      expect(t.open.execute).not.toHaveBeenCalled();
    });

  it('falha ao fechar a R02 propaga e não abre R03 (o evento é retentado; nada pela metade)', async () => {
    const t = build(['v-1'], new Error('banco indisponível'));
    await expect(t.handler({ workerId: 'w-1' }, META)).rejects.toThrow('banco indisponível');
    expect(t.open.execute).not.toHaveBeenCalled();
  });
});
