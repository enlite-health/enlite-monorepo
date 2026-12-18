/**
 * PresenceReviewUseCase (spec 126 F10): o ajuste nasce da LINHA da fila, então os ids que o attendance já entrega (ocorrência, prestador, slot, dia)
 * passam na resposta — a tela nunca os busca em outro lugar. Morre se o caso de uso voltar a descartar algum deles.
 */
import { PresenceReviewUseCase } from '../PresenceReviewUseCase';
import type { PresenceReviewGateway, ReviewItemEnricher, ReviewQueueEntry } from '../ports/PresenceReviewPorts';

const entry = (over: Partial<ReviewQueueEntry> = {}): ReviewQueueEntry => ({
  kind: 'EXCEPTION_PENDING', id: 'e1', occurrenceId: 'o1', workerId: 'w1', slotId: 's1', onDate: '2026-11-25', occurredAt: '2026-11-25T14:00:00.000Z',
  reason: 'GPS_INDOOR', exceptionKind: 'GEO_DECLARED', distanceM: 180, accuracyM: 35, ...over,
});

function useCase(items: ReviewQueueEntry[]): PresenceReviewUseCase {
  const gateway: PresenceReviewGateway = { queue: jest.fn().mockResolvedValue({ items, nextCursor: null }), decide: jest.fn() };
  const enricher: ReviewItemEnricher = { enrich: jest.fn().mockResolvedValue(new Map()) };
  return new PresenceReviewUseCase(gateway, enricher, async () => ['AR']);
}

describe('PresenceReviewUseCase.queue — ids da linha', () => {
  it('devolve occurrenceId, workerId, slotId e onDate do próprio item do attendance', async () => {
    const out = await useCase([entry()]).queue({ actorUid: 'u1' });
    expect(out.items[0]).toMatchObject({ id: 'e1', occurrenceId: 'o1', workerId: 'w1', slotId: 's1', onDate: '2026-11-25' });
  });

  it('item sem turno (entrada recusada) chega com slotId null — a tela não oferece ajuste', async () => {
    const out = await useCase([entry({ kind: 'ENTRY_REFUSED_NO_ENTRY', id: 'o9', occurrenceId: 'o9', slotId: null, onDate: null })]).queue({ actorUid: 'u1' });
    expect(out.items[0]).toMatchObject({ occurrenceId: 'o9', workerId: 'w1', slotId: null, onDate: null });
  });
});
