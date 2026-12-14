import type { Pool, PoolClient } from 'pg';
import { ListMyEnquadres, RespondToEnquadre, toMyEnquadreItem } from '../MyEnquadresUseCases';
import type { MyEnquadresRepository, MyEnquadreRow } from '../../infrastructure/MyEnquadresRepository';

jest.mock('@shared/database/actorContext', () => ({ withActorContext: (_p: unknown, fn: (c: PoolClient) => unknown) => fn({} as PoolClient) }));

const EV = '3f2c1a9e-5b7d-4c8e-9a1b-2d3e4f5a6b7c';
const row: MyEnquadreRow = {
  event_id: EV, starts_at: new Date('2026-12-20T15:00:00Z'), ends_at: new Date('2026-12-20T16:00:00Z'), case_number: 123,
  meet_link: null, worker_response: 'confirmed', worker_responded_at: new Date('2026-12-13T12:00:00Z'),
};

describe('MyEnquadresUseCases (spec 119)', () => {
  it('mapeia a linha para o item do contrato (ISO, caseNumber string, nulos preservados)', () => {
    expect(toMyEnquadreItem(row)).toEqual({
      eventId: EV, startsAt: '2026-12-20T15:00:00.000Z', endsAt: '2026-12-20T16:00:00.000Z', caseNumber: '123',
      meetLink: null, workerResponse: 'confirmed', workerRespondedAt: '2026-12-13T12:00:00.000Z',
    });
    expect(toMyEnquadreItem({ ...row, case_number: null, worker_response: null, worker_responded_at: null }))
      .toMatchObject({ caseNumber: null, workerResponse: null, workerRespondedAt: null });
  });

  it('GET: lista do repositório com o uid do token', async () => {
    const repo = { list: jest.fn().mockResolvedValue([row]) } as unknown as MyEnquadresRepository;
    const out = await new ListMyEnquadres({} as Pool, repo).execute('uid-1');
    expect(out.enquadres).toHaveLength(1);
    expect((repo.list as jest.Mock).mock.calls[0][1]).toBe('uid-1');
  });

  const respond = (repo: Partial<MyEnquadresRepository>, id: string, body: unknown) =>
    new RespondToEnquadre({} as Pool, repo as MyEnquadresRepository).execute('uid-1', id, body);

  it('corpo inválido: INVALID_RESPONSE sem tocar o banco', async () => {
    const repo = { respond: jest.fn(), diagnose: jest.fn() };
    for (const b of [undefined, 'maybe', '', 1, null, 'Confirmed']) expect(await respond(repo, EV, b)).toEqual({ ok: false, code: 'INVALID_RESPONSE' });
    expect(repo.respond).not.toHaveBeenCalled();
  });

  it(':eventId que não é uuid: ENQUADRE_NOT_FOUND sem tocar o banco', async () => {
    const repo = { respond: jest.fn(), diagnose: jest.fn() };
    expect(await respond(repo, 'nao-e-uuid', 'confirmed')).toEqual({ ok: false, code: 'ENQUADRE_NOT_FOUND' });
    expect(repo.respond).not.toHaveBeenCalled();
  });

  it('0 linhas no UPDATE: o código vem do diagnóstico da mesma transação; com linha, devolve o item', async () => {
    const ok = await respond({ respond: jest.fn().mockResolvedValue(row) }, EV, 'declined');
    expect(ok).toEqual({ ok: true, item: toMyEnquadreItem(row) });
    const diagnose = jest.fn().mockResolvedValue('ENQUADRE_STARTED');
    expect(await respond({ respond: jest.fn().mockResolvedValue(null), diagnose }, EV, 'confirmed')).toEqual({ ok: false, code: 'ENQUADRE_STARTED' });
    expect(diagnose).toHaveBeenCalledWith(expect.anything(), 'uid-1', EV);
  });
});
