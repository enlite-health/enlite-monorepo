import express from 'express';
import request from 'supertest';
import { createPrescreeningEventsInternalRoutes } from '../prescreeningEventsInternalRoutes';

const event = {
  eventId: '11111111-1111-4111-8111-111111111101', type: 'ANALYZED', sessionId: '11111111-1111-4111-8111-111111111102',
  workerId: '11111111-1111-4111-8111-111111111103', jobPostingId: '11111111-1111-4111-8111-111111111104',
  verdict: 'QUALIFIED', score: 7.5, source: 'engine', occurredAt: '2026-01-01T10:00:00Z',
};
const push = (e: unknown) => ({ message: { data: Buffer.from(JSON.stringify(e)).toString('base64') } });

function appWith(execute: jest.Mock) {
  const app = express();
  app.use(express.json());
  app.use('/api/internal', createPrescreeningEventsInternalRoutes({ execute }));
  return app;
}

describe('POST /api/internal/prescreening/events', () => {
  it('envelope válido → 200 {eventId, outcome} e 1 chamada', async () => {
    const execute = jest.fn().mockResolvedValue({ outcome: 'CARD_MOVED' });
    const res = await request(appWith(execute)).post('/api/internal/prescreening/events').send(push(event));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ eventId: event.eventId, outcome: 'CARD_MOVED' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toEqual(event);
  });

  it('sem message.data → 400 e 0 chamada', async () => {
    const execute = jest.fn();
    const res = await request(appWith(execute)).post('/api/internal/prescreening/events').send({ message: {} });
    expect(res.status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('data que não é base64 de JSON → 400', async () => {
    const execute = jest.fn();
    const res = await request(appWith(execute)).post('/api/internal/prescreening/events').send({ message: { data: '!!!nao-json' } });
    expect(res.status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('evento com campo extra answer → 400 e 0 chamada', async () => {
    const execute = jest.fn();
    const res = await request(appWith(execute)).post('/api/internal/prescreening/events').send(push({ ...event, answer: 'x' }));
    expect(res.status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('STATUS_CHANGED → 400 e 0 chamada', async () => {
    const execute = jest.fn();
    const res = await request(appWith(execute)).post('/api/internal/prescreening/events').send(push({ ...event, type: 'STATUS_CHANGED' }));
    expect(res.status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('source human → 400 e 0 chamada', async () => {
    const execute = jest.fn();
    const res = await request(appWith(execute)).post('/api/internal/prescreening/events').send(push({ ...event, source: 'human' }));
    expect(res.status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('caso de uso lança → 500 com corpo fixo, sem a mensagem do erro', async () => {
    const execute = jest.fn().mockRejectedValue(new Error('detalhe sensível da linha'));
    const res = await request(appWith(execute)).post('/api/internal/prescreening/events').send(push(event));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Processing failed' });
    expect(JSON.stringify(res.body)).not.toContain('sensível');
  });

  it('DUPLICATE_EVENT → 200', async () => {
    const execute = jest.fn().mockResolvedValue({ outcome: 'DUPLICATE_EVENT' });
    const res = await request(appWith(execute)).post('/api/internal/prescreening/events').send(push(event));
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('DUPLICATE_EVENT');
  });
});
