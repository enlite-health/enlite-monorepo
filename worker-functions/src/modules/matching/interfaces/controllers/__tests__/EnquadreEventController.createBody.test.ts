/**
 * Spec 113 (A1): o corpo da criação aceita enquadre SEM convocado — a reunião semanal agenda antes de haver Completado.
 * Morre se o `.min(1)` voltar.
 */
import { createBody } from '../EnquadreEventController';

const BASE = { hostId: '11111111-1111-4111-8111-111111111111', startsAt: '2026-12-10T14:00', durationMinutes: 60 };

describe('createBody — workerIds opcional (spec 113)', () => {
  it('workerIds vazio é aceito', () => {
    const out = createBody.safeParse({ ...BASE, workerIds: [] });
    expect(out.success && out.data.workerIds).toEqual([]);
  });

  it('workerIds ausente vira lista vazia', () => {
    const out = createBody.safeParse(BASE);
    expect(out.success && out.data.workerIds).toEqual([]);
  });

  it('continua recusando id inválido e mais de 50', () => {
    expect(createBody.safeParse({ ...BASE, workerIds: ['nao-uuid'] }).success).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(createBody.safeParse({ ...BASE, workerIds: many }).success).toBe(false);
  });
});
