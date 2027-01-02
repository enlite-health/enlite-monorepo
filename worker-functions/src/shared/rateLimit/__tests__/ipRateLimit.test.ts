import express from 'express';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { ipRateLimitPerMinute } from '../ipRateLimit';

const SRC = join(__dirname, '../../..');

describe('ipRateLimitPerMinute', () => {
  const app = express().get('/x', ipRateLimitPerMinute(2), (_req, res) => { res.sendStatus(200); });
  const hit = async (xff: string) => (await request(app).get('/x').set('X-Forwarded-For', xff)).status;

  it('conta por pessoa (último salto): quem esgota o limite não trava os outros, e trocar o 1º item não fura', async () => {
    expect([await hit('6.6.6.1, 1.1.1.1'), await hit('6.6.6.2, 1.1.1.1'), await hit('6.6.6.3, 1.1.1.1')]).toEqual([200, 200, 429]);
    expect(await hit('6.6.6.1, 2.2.2.2')).toBe(200);
  });

  // Limitador sem `keyGenerator` volta a pôr todos no mesmo balde, e nada acusa.
  it.each(['index.ts', 'modules/identity/interfaces/routes/authTelemetryRoutes.ts'])('%s só usa o limitador com chave por pessoa', (file) => {
    const source = readFileSync(join(SRC, file), 'utf8');
    expect(source).not.toMatch(/\brateLimit\(/);
    expect(source).toMatch(/ipRateLimitPerMinute\(\d+/);
  });
});
