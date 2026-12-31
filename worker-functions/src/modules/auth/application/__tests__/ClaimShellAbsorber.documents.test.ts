import { ClaimShellAbsorber, CLAIM_CONFLICT } from '../ClaimShellAbsorber';

jest.mock('@shared/logging', () => {
  const shared = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { child: () => shared, ...shared }, reportError: jest.fn() };
});
jest.mock('../../../worker/infrastructure/WorkerStatusRepository', () => ({
  recalculateWorkerStatus: jest.fn().mockResolvedValue(null),
}));

const X = '0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f';
const IMP = 'a1b2c3d4-1234-4abc-8def-9876543210ab';

/** `content`: tabela → fichas que têm linha nela. */
async function absorb(content: Record<string, string[]>, own: { phone: string | null; phone_verified_at: Date | null } = { phone: null, phone_verified_at: null }) {
  const client = {
    release: jest.fn(),
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM workers WHERE id = ANY')) {
        return { rowCount: 2, rows: [
          { id: X, ...own, is_test: false, merged_into_id: null, phone_normalized: own.phone },
          { id: IMP, phone: '+5491155261243', is_test: false, merged_into_id: null, phone_normalized: '5491155261243' },
        ] };
      }
      const table = /SELECT 1 FROM (\w+) WHERE worker_id = \$1/.exec(sql)?.[1];
      const hit = table !== undefined && (content[table] ?? []).includes(String(params?.[0]));
      return { rowCount: hit ? 1 : 0, rows: [] };
    }),
  };
  const merge = jest.fn().mockResolvedValue(undefined);
  const absorber = new ClaimShellAbsorber({ connect: jest.fn().mockResolvedValue(client) } as never, { executeSingleMerge: merge } as never);
  const result = await absorber.absorbImportedIntoExisting({ existingId: X, importedId: IMP, authUid: 'uid' });
  return { result, merge, client };
}

describe('ClaimShellAbsorber: documentos na ficha da conta', () => {
  it.each(['worker_documents', 'worker_additional_documents'])('%s só na ficha da conta não barra a união', async (table) => {
    const { result, merge } = await absorb({ [table]: [X] });
    expect(result.isSuccess).toBe(true);
    expect(merge).toHaveBeenCalledWith(expect.objectContaining({ survivorId: X, absorbedId: IMP }));
  });

  it('worker_documents nas DUAS fichas: CLAIM_CONFLICT (a união apagaria os da importada)', async () => {
    const { result, merge } = await absorb({ worker_documents: [X, IMP] });
    expect(result.error).toBe(CLAIM_CONFLICT);
    expect(merge).not.toHaveBeenCalled();
  });

  it.each(['worker_job_applications', 'encuadres', 'patient_itinerary_assignment'])('%s na ficha da conta segue barrando', async (table) => {
    const { result, merge } = await absorb({ [table]: [X] });
    expect(result.error).toBe(CLAIM_CONFLICT);
    expect(merge).not.toHaveBeenCalled();
  });
});

describe('ClaimShellAbsorber: phone already on the account', () => {
  const clearsPhone = (client: { query: jest.Mock }) =>
    client.query.mock.calls.findIndex(([sql]) => /UPDATE workers SET phone = NULL, phone_encrypted = NULL, whatsapp_phone_encrypted = NULL/.test(String(sql)));

  it('never verified (31/12, `54954…`): yields to the number just proved, cleared BEFORE the merge', async () => {
    const { result, merge, client } = await absorb({}, { phone: '5495455261243', phone_verified_at: null });
    expect(result.isSuccess).toBe(true);
    const at = clearsPhone(client);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(client.query.mock.calls[at][1]).toEqual([X]);
    expect(client.query.mock.invocationCallOrder[at]).toBeLessThan(merge.mock.invocationCallOrder[0]);
  });

  it('verified: still CLAIM_CONFLICT and nothing is cleared', async () => {
    const { result, merge, client } = await absorb({}, { phone: '5491155261299', phone_verified_at: new Date() });
    expect(result.error).toBe(CLAIM_CONFLICT);
    expect(merge).not.toHaveBeenCalled();
    expect(clearsPhone(client)).toBe(-1);
  });

  it('unverified phone but the account has applications: refused before clearing anything', async () => {
    const { result, client } = await absorb({ worker_job_applications: [X] }, { phone: '5495455261243', phone_verified_at: null });
    expect(result.error).toBe(CLAIM_CONFLICT);
    expect(clearsPhone(client)).toBe(-1);
  });
});
