import express from 'express';
import request from 'supertest';
import { createReguaInternalRoutes } from '../reguaInternalRoutes';
import type { FireResult } from '../../application/FireStepUseCase';

// Spec 123 T041: a rota do Cloud Tasks só repassa o stepId ao caso de uso e responde 204 em qualquer desfecho de negócio.
const ID = '3f0c2a52-6a5e-4a2b-9c55-0d6b1f4c9a11';

const app = (execute: (id: string) => Promise<FireResult>) => {
  const a = express();
  a.use('/api/internal', createReguaInternalRoutes({ execute }));
  return request(a);
};

describe('POST /api/internal/regua/steps/:id/fire', () => {
  it.each(['SENT', 'SKIPPED', 'CANCELLED', 'RESCHEDULED', 'FIRED', 'IGNORED'] as const)('desfecho %s -> 204 sem corpo', async (outcome) => {
    const seen: string[] = [];
    const res = await app(async (id) => { seen.push(id); return { outcome }; }).post(`/api/internal/regua/steps/${ID}/fire`);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expect(seen).toEqual([ID]);
  });

  it('id que não é uuid -> 400 e o caso de uso nem roda', async () => {
    const seen: string[] = [];
    const res = await app(async (id) => { seen.push(id); return { outcome: 'SENT' }; }).post('/api/internal/regua/steps/nao-e-uuid/fire');
    expect(res.status).toBe(400);
    expect(seen).toEqual([]);
  });

  it('falha transitória do caso de uso -> 500 sem eco do erro (Cloud Tasks re-tenta)', async () => {
    const res = await app(async () => { throw new Error('boom com dado pessoal'); }).post(`/api/internal/regua/steps/${ID}/fire`);
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('boom');
  });
});
