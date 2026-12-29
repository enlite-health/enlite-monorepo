import { createReguaRegistrationCompletedHandler } from '../ReguaRegistrationCompletedHandler';

const META = { eventId: 'evt-1' };

function build(handleErr?: Error) {
  const calls: string[] = [];
  const handle = { execute: jest.fn(async () => { calls.push('handle'); if (handleErr) throw handleErr; return { applied: true }; }) };
  const next = { execute: jest.fn(async () => { calls.push('next'); }) };
  return { calls, handle, next, handler: createReguaRegistrationCompletedHandler({ handle, next }) };
}

describe('ReguaRegistrationCompletedHandler (worker.registration_completed → fecha R02, abre UMA R03)', () => {
  it('entrega REGISTRATION_COMPLETED à R02 do AT (sem vaga na chave) ANTES de abrir a R03', async () => {
    const t = build();
    await t.handler({ workerId: 'w-1' }, META);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R02_PENDING_PROFILE', event: { type: 'REGISTRATION_COMPLETED' }, workerId: 'w-1', jobPostingId: null });
    expect(t.calls[0]).toBe('handle');
  });

  it('abre só a próxima R03 do AT, depois de fechar a R02 (spec 137)', async () => {
    const t = build();
    await t.handler({ workerId: 'w-1' }, META);
    expect(t.next.execute).toHaveBeenCalledTimes(1);
    expect(t.next.execute).toHaveBeenCalledWith('w-1');
    expect(t.calls).toEqual(['handle', 'next']);
  });

  it.each([['sem workerId', {}], ['workerId vazio', { workerId: '' }], ['workerId numérico', { workerId: 7 }]])(
    'payload inválido (%s) lança e não toca a régua', async (_n, payload) => {
      const t = build();
      await expect(t.handler(payload, META)).rejects.toThrow('worker.registration_completed');
      expect(t.handle.execute).not.toHaveBeenCalled();
      expect(t.next.execute).not.toHaveBeenCalled();
    });

  it('falha ao fechar a R02 propaga e não abre R03 (o evento é retentado; nada pela metade)', async () => {
    const t = build(new Error('banco indisponível'));
    await expect(t.handler({ workerId: 'w-1' }, META)).rejects.toThrow('banco indisponível');
    expect(t.next.execute).not.toHaveBeenCalled();
  });
});
