import express from 'express';
import request from 'supertest';
import { logger } from '@shared/logging';
import { SendEnquadreDailyReportUseCase } from '../../application/SendEnquadreDailyReportUseCase';
import { EnquadreDailyReportInternalController } from '../controllers/EnquadreDailyReportInternalController';
import { mountEnquadreDailyReportInternal } from '../routes/enquadreDailyReportInternalRoutes';

const ROUTE = '/api/internal/reports/enquadres-diario';
const SECRET = 'segredo-de-teste';
const REPORT = {
  weekStart: '2026-11-29',
  generatedAt: '03/12/2026 18:10',
  days: [{ day: '2026-11-30', events: 1, invited: 3, selected: 1, quickResponse: 0, rejected: 0, returned: 0 }],
  invitations: [],
  links: [],
  linkPostings: 0,
};

describe('POST /api/internal/reports/enquadres-diario (spec 112)', () => {
  const before = process.env.INTERNAL_TOKEN_SECRET;
  let read: jest.Mock;
  let send: jest.Mock;
  let app: express.Express;

  beforeAll(() => {
    process.env.INTERNAL_TOKEN_SECRET = SECRET;
  });
  afterAll(() => {
    process.env.INTERNAL_TOKEN_SECRET = before;
  });

  beforeEach(() => {
    read = jest.fn().mockResolvedValue(REPORT);
    send = jest.fn().mockResolvedValue(undefined);
    app = express();
    app.use(express.json());
    const clock = () => new Date('2026-12-06T01:00:00Z'); // sábado 22h em BA
    mountEnquadreDailyReportInternal(app, new EnquadreDailyReportInternalController(new SendEnquadreDailyReportUseCase({ read }, { send }), clock));
  });

  const post = (body: unknown, secret: string | null = SECRET) => {
    const r = request(app).post(ROUTE);
    if (secret !== null) r.set('X-Internal-Secret', secret);
    return r.send(body as object);
  };

  it('aceite 4: sem segredo ou com segredo errado → 403, nada lido', async () => {
    expect((await post({ to: ['a@example.test'], dryRun: true }, null)).status).toBe(403);
    expect((await post({ to: ['a@example.test'], dryRun: true }, 'errado')).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });

  it('aceite 3: dryRun → 200 com html e totais, mailer com 0 chamadas; a data padrão é hoje em BA', async () => {
    const res = await post({ to: ['a@example.test'], dryRun: true });
    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(0);
    expect(res.body.sent).toBe(0);
    expect(res.body.totals).toEqual({ events: 1, invited: 3, invitations: 0, links: 0 });
    expect(res.body.html).toContain('<!DOCTYPE html>');
    expect(read).toHaveBeenCalledWith('2026-12-05');
  });

  it('envio: um por destinatário; log `done` com sent e totais e SEM destinatário', async () => {
    const info = jest.spyOn(logger, 'info');
    const res = await post({ to: ['a@example.test', 'b@example.test'], referenceDate: '2026-11-30' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ totals: { events: 1, invited: 3, invitations: 0, links: 0 }, sent: 2 });
    expect(read).toHaveBeenCalledWith('2026-11-30');
    const done = info.mock.calls.find((c) => (c[0] as { msg?: string }).msg === '[reports/enquadres-diario] done');
    expect(done?.[0]).toMatchObject({ sent: 2, invited: 3 });
    expect(JSON.stringify(info.mock.calls)).not.toContain('example.test');
    info.mockRestore();
  });

  it('corpo inválido → 400 sem eco: sem `to`, `to` vazio, mais de 5, e-mail inválido, data inválida, chave extra', async () => {
    const six = Array.from({ length: 6 }, (_, i) => `p${i}@example.test`);
    for (const body of [{}, { to: [] }, { to: six }, { to: ['não-é-email'] }, { to: ['a@example.test'], referenceDate: '03/12/2026' }, { to: ['a@example.test'], x: 1 }]) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).not.toContain('example.test');
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('erro do canal → 500 (o Scheduler re-tenta)', async () => {
    send.mockRejectedValueOnce(new Error('sendgrid down'));
    expect((await post({ to: ['a@example.test'] })).status).toBe(500);
  });
});
