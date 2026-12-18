/**
 * PresenceTimeUseCase.pending (spec 126 F10): a lista de ajustes por aprovar sai com nome do prestador, caso e horário do turno (o MESMO enriquecimento da
 * fila de revisão) e com o nome de quem lançou. O uid de quem lançou continua indo (a tela trava o "vos"); nome ausente = null, a tela diz "otra persona".
 */
import { PresenceTimeUseCase } from '../PresenceTimeUseCase';
import type { PendingAdjustment, PresenceTimeGateway } from '../ports/PresenceTimePorts';
import type { ItemFactsEnricher, StaffNameDirectory } from '../ports/PresenceReviewPorts';

const pending = (over: Partial<PendingAdjustment> = {}): PendingAdjustment => ({
  adjustmentId: 'a1', occurrenceId: 'o1', workerId: 'w1', country: 'AR', onDate: '2026-11-25', adjustedFrom: '2026-11-25T11:00:00.000Z',
  adjustedTo: '2026-11-25T19:00:00.000Z', reasonCode: 'FORGOT_CHECK_OUT', note: null, requestedByUid: 'coord-a', receivedAt: '2026-11-26T10:00:00.000Z', ...over,
});

describe('PresenceTimeUseCase.pending — enriquecido', () => {
  it('nome, caso e horário do turno pelo enriquecedor da fila; nome de quem lançou pelo diretório de staff', async () => {
    const gateway = { pending: jest.fn().mockResolvedValue([pending(), pending({ adjustmentId: 'a2', occurrenceId: 'o2', workerId: 'w2', requestedByUid: 'coord-x' })]) } as unknown as PresenceTimeGateway;
    const enrichKeyed = jest.fn().mockResolvedValue(new Map([['a1', { workerName: 'Fulana Prueba', caseNumber: 1234, startTime: '08:00', endTime: '16:00', onDate: '2026-11-25' }]]));
    const staffNames = jest.fn().mockResolvedValue(new Map([['coord-a', 'Mengano Ejemplo']]));
    const enricher: ItemFactsEnricher & StaffNameDirectory = { enrichKeyed, staffNames };
    const out = await new PresenceTimeUseCase(gateway, async () => ['AR'], enricher).pending({ actorUid: 'u1' });

    expect(enrichKeyed).toHaveBeenCalledWith([
      { key: 'a1', occurrenceId: 'o1', workerId: 'w1', onDate: '2026-11-25', occurredAt: '2026-11-25T11:00:00.000Z' },
      { key: 'a2', occurrenceId: 'o2', workerId: 'w2', onDate: '2026-11-25', occurredAt: '2026-11-25T11:00:00.000Z' },
    ]);
    expect(staffNames).toHaveBeenCalledWith(['coord-a', 'coord-x']);
    expect(out.items[0]).toMatchObject({ adjustmentId: 'a1', workerName: 'Fulana Prueba', caseNumber: 1234, startTime: '08:00', endTime: '16:00', requestedByUid: 'coord-a', requestedByName: 'Mengano Ejemplo' });
    expect(out.items[1]).toMatchObject({ adjustmentId: 'a2', workerName: null, caseNumber: null, startTime: null, endTime: null, requestedByName: null });
  });

  it('lista vazia não consulta o banco', async () => {
    const gateway = { pending: jest.fn().mockResolvedValue([]) } as unknown as PresenceTimeGateway;
    const enricher = { enrichKeyed: jest.fn(), staffNames: jest.fn() };
    await new PresenceTimeUseCase(gateway, async () => ['AR'], enricher).pending({ actorUid: 'u1' });
    expect(enricher.enrichKeyed).not.toHaveBeenCalled();
    expect(enricher.staffNames).not.toHaveBeenCalled();
  });
});
