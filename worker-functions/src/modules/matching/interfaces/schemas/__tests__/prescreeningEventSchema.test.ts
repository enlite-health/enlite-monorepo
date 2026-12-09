import { prescreeningEventSchema } from '../prescreeningEventSchema';

const valid = {
  eventId: '11111111-1111-4111-8111-111111111101', type: 'ANALYZED', sessionId: '11111111-1111-4111-8111-111111111102',
  workerId: '11111111-1111-4111-8111-111111111103', jobPostingId: '11111111-1111-4111-8111-111111111104',
  verdict: 'QUALIFIED', score: 7.5, source: 'engine', occurredAt: '2026-01-01T10:00:00Z',
};
const ok = (o: object) => prescreeningEventSchema.safeParse(o).success;

describe('prescreeningEventSchema', () => {
  it('evento do §9.2 válido', () => expect(ok(valid)).toBe(true));
  it('INITIATED com verdict e score null', () => expect(ok({ ...valid, type: 'INITIATED', verdict: null, score: null })).toBe(true));
  it('WITHDRAWN aceito', () => expect(ok({ ...valid, type: 'WITHDRAWN', verdict: null, score: null })).toBe(true));
  it('campo extra answer rejeitado (CA-10)', () => expect(ok({ ...valid, answer: 'x' })).toBe(false));
  it('campo extra workerName rejeitado', () => expect(ok({ ...valid, workerName: 'x' })).toBe(false));
  it('type fora da lista', () => expect(ok({ ...valid, type: 'OTHER' })).toBe(false));
  it('eventId não uuid', () => expect(ok({ ...valid, eventId: 'abc' })).toBe(false));
  it('score 11', () => expect(ok({ ...valid, score: 11 })).toBe(false));
  it('occurredAt sem fuso', () => expect(ok({ ...valid, occurredAt: '2026-01-01T10:00:00' })).toBe(false));
});
