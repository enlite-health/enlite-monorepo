import type { Request, Response } from 'express';
import { logger } from '@shared/logging';
import { PersonTreeController } from '../PersonTreeController';

const PID = '11111111-1111-4111-8111-111111111111';

function res() {
  const r = { status: jest.fn(), json: jest.fn() } as unknown as Response & { status: jest.Mock; json: jest.Mock };
  r.status.mockReturnValue(r);
  return r;
}
const req = (pid: string) => ({ params: { pid } }) as unknown as Request;

describe('PersonTreeController', () => {
  it('devolve os pids da árvore, ordenados', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ pid: 'b' }, { pid: 'a' }] });
    const r = res();
    await new PersonTreeController({ query } as never).tree(req(PID), r);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('iam.person_tree'), [PID]);
    expect(r.json).toHaveBeenCalledWith(['a', 'b']);
  });

  it('árvore vazia (pid desconhecido) → 404', async () => {
    const r = res();
    await new PersonTreeController({ query: jest.fn().mockResolvedValue({ rows: [] }) } as never).tree(req(PID), r);
    expect(r.status).toHaveBeenCalledWith(404);
  });

  it('pid que não é uuid → 400, sem tocar no banco', async () => {
    const query = jest.fn();
    const r = res();
    await new PersonTreeController({ query } as never).tree(req('nao-e-uuid'), r);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(query).not.toHaveBeenCalled();
  });

  it('erro de banco → 500', async () => {
    const r = res();
    await new PersonTreeController({ query: jest.fn().mockRejectedValue(new Error('x')) } as never).tree(req(PID), r);
    expect(r.status).toHaveBeenCalledWith(500);
  });
});

describe('PersonTreeController.root', () => {
  const ROOT = '22222222-2222-4222-8222-222222222222';
  const LOGIN = 'CANARIO-134-login';
  const rootReq = (query: Record<string, unknown>) => ({ query }) as unknown as Request;
  const found = () => jest.fn().mockResolvedValue({ rows: [{ pid: ROOT }] });

  it.each([
    ['login', LOGIN, `iam.person_root(iam.resolve_person('firebase', $1))`],
    ['personId', PID, 'iam.person_root($1::uuid)'],
  ])('200 with only the root, by %s', async (param, value, sql) => {
    const query = found();
    const r = res();
    await new PersonTreeController({ query } as never).root(rootReq({ [param]: value }), r);
    expect(query).toHaveBeenCalledWith(expect.stringContaining(sql), [value]);
    expect(r.json).toHaveBeenCalledWith({ personId: ROOT });
  });

  it.each([
    ['neither parameter', {}],
    ['both parameters', { login: LOGIN, personId: PID }],
    ['empty login', { login: '' }],
    ['empty personId', { personId: '' }],
    ['empty login beside personId', { login: '', personId: PID }],
    ['repeated login', { login: [LOGIN, LOGIN] }],
    ['repeated personId', { personId: [PID, PID] }],
    ['personId that is not a uuid', { personId: 'not-a-uuid' }],
  ])('400 without touching the database: %s', async (_case, params) => {
    const query = found();
    const r = res();
    await new PersonTreeController({ query } as never).root(rootReq(params), r);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['a null root', [{ pid: null }]],
    ['no row', []],
  ])('404 on %s', async (_case, rows) => {
    const r = res();
    await new PersonTreeController({ query: jest.fn().mockResolvedValue({ rows }) } as never).root(rootReq({ login: LOGIN }), r);
    expect(r.status).toHaveBeenCalledWith(404);
  });

  it('500 with a generic body, logging the error name only', async () => {
    const log = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
    const r = res();
    const query = jest.fn().mockRejectedValue(new TypeError(`boom ${LOGIN}`));
    await new PersonTreeController({ query } as never).root(rootReq({ login: LOGIN }), r);
    expect(r.status).toHaveBeenCalledWith(500);
    expect(r.json).toHaveBeenCalledWith({ success: false, error: 'Failed to resolve person root' });
    expect(log).toHaveBeenCalledWith({ error: 'TypeError' }, '[persons/root] failed to resolve root');
    log.mockRestore();
  });
});
