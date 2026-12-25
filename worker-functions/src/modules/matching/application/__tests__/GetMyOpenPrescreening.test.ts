import type { Pool, PoolClient } from 'pg';
import { GetMyOpenPrescreening } from '../GetMyOpenPrescreening';
import type { MyOpenPrescreeningRepository } from '../../infrastructure/MyOpenPrescreeningRepository';

jest.mock('@shared/database/actorContext', () => ({ withActorContext: (_p: unknown, fn: (c: PoolClient) => unknown) => fn({} as PoolClient) }));

const JOB = '3f2c1a9e-5b7d-4c8e-9a1b-2d3e4f5a6b7c';

describe('GetMyOpenPrescreening (spec 120)', () => {
  it('devolve a vaga do repositório, com o uid do token', async () => {
    const repo = { findOpenJobPostingId: jest.fn().mockResolvedValue(JOB) } as unknown as MyOpenPrescreeningRepository;
    expect(await new GetMyOpenPrescreening({} as Pool, repo).execute('uid-1')).toEqual({ jobPostingId: JOB });
    expect((repo.findOpenJobPostingId as jest.Mock).mock.calls[0][1]).toBe('uid-1');
  });

  it('nenhuma aberta: { jobPostingId: null }', async () => {
    const repo = { findOpenJobPostingId: jest.fn().mockResolvedValue(null) } as unknown as MyOpenPrescreeningRepository;
    expect(await new GetMyOpenPrescreening({} as Pool, repo).execute('uid-1')).toEqual({ jobPostingId: null });
  });
});
