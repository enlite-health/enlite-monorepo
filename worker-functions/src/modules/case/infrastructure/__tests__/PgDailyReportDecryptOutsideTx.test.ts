/**
 * DC-20 nas LEITURAS: a decifra do KMS (relato do replay, rótulos da OM, painel do admin) nunca acontece com a transação/conexão aberta.
 * Espião de ORDEM: `withActorContext` registra "tx-open"/"tx-closed" e o KMS registra "decrypt" no mesmo log. Dado sintético, marcador `CIFRADO-ESPIA`.
 */
import { PgDailyReportRepository } from '../PgDailyReportRepository';
import { PgDailyReportAdminReader } from '../PgDailyReportAdminReader';

const log: string[] = [];
const mockClient = { query: jest.fn() };

jest.mock('@shared/database/actorContext', () => ({
  withActorContext: async (_pool: unknown, work: (c: unknown) => Promise<unknown>) => {
    log.push('tx-open');
    try {
      return await work(mockClient);
    } finally {
      log.push('tx-closed');
    }
  },
}));

const CIFRADO = 'CIFRADO-ESPIA';
const kms = () => ({ encrypt: jest.fn(), decrypt: jest.fn().mockImplementation(async () => { log.push('decrypt'); return 'texto sintetico'; }) }) as never;

beforeEach(() => { log.length = 0; mockClient.query.mockReset(); });

describe('decifra fora da transação (DC-20, leituras)', () => {
  it('replay: `reportById` lê o relato selado SEM chamar o KMS; `openNarrative` decifra DEPOIS do fim da transação', async () => {
    mockClient.query
      .mockResolvedValueOnce({ rows: [{
        worker_id: 'w1', slot_id: 's1', on_date: '2026-11-20', pti_version_id: null, narrative: null, narrative_encrypted: CIFRADO,
        narrative_source: 'TYPED', device_submitted_at: new Date(), app_version: '1.0.0',
      }] })
      .mockResolvedValueOnce({ rows: [] });
    const repo = new PgDailyReportRepository({} as never, kms());
    const stored = await repo.run((tx) => tx.reportById('r1'));
    expect(log).toEqual(['tx-open', 'tx-closed']); // 0 decrypt dentro
    expect(await repo.openNarrative((stored as NonNullable<typeof stored>).narrative)).toBe('texto sintetico');
    expect(log).toEqual(['tx-open', 'tx-closed', 'decrypt']);
  });

  it('OM do molde: `omOptionsOf` devolve o rótulo cifrado SEM KMS; `openOmLabels` decifra depois da transação', async () => {
    mockClient.query.mockResolvedValueOnce({ rows: [
      { id: 'p1', objective_id: 'o1', activity_id: null, position: 1, label_encrypted: CIFRADO },
      { id: 'p2', objective_id: 'o1', activity_id: null, position: 2, label_encrypted: CIFRADO },
    ] });
    const repo = new PgDailyReportRepository({} as never, kms());
    const sealed = await repo.run((tx) => tx.omOptionsOf('v1'));
    expect(log).toEqual(['tx-open', 'tx-closed']);
    const opened = await repo.openOmLabels(sealed);
    expect(log).toEqual(['tx-open', 'tx-closed', 'decrypt', 'decrypt']);
    expect(opened.get('objective:o1')?.map((o) => [o.id, o.label])).toEqual([['p1', 'texto sintetico'], ['p2', 'texto sintetico']]);
  });

  it('painel do admin (com a célula): relato e rótulos das picks são decifrados só DEPOIS do fim da transação', async () => {
    const base = { worker_id: 'w1', pti_version_id: null, narrative_source: 'TYPED', device_submitted_at: new Date(), received_at: new Date(), app_version: '1.0.0', guard_ends_at: new Date() };
    mockClient.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rows: [{ id: 'a', on_date: '2026-11-20', narrative: null, narrative_encrypted: CIFRADO, ...base }, { id: 'b', on_date: '2026-11-19', narrative: null, narrative_encrypted: CIFRADO, ...base }] })
      .mockResolvedValueOnce({ rows: [{ report_id: 'a', objective_id: 'o1', activity_id: null, item_title: 't', scale_code: 'OM', option_code: 'LISTA', count_value: null, reason_code: null, score: null, immediate_alert: false, answer_id: 'x1', picks_count: 1 }] })
      .mockResolvedValueOnce({ rows: [{ answer_id: 'x1', id: 'p1', label_encrypted: CIFRADO }] });
    const out = await new PgDailyReportAdminReader({} as never, kms()).listForPatient({ patientId: 'p', from: null, to: null, withNarrative: true });
    expect(log.indexOf('tx-closed')).toBe(1); // nada entre abrir e fechar
    expect(log).toEqual(['tx-open', 'tx-closed', 'decrypt', 'decrypt', 'decrypt']); // 1 rótulo + 2 relatos, todos depois
    expect(out?.map((r) => r.narrative)).toEqual(['texto sintetico', 'texto sintetico']);
    expect(out?.[0].answers[0].picks).toEqual([{ id: 'p1', label: 'texto sintetico' }]);
  });

  it('painel do admin SEM a célula: nenhum decrypt, em momento nenhum', async () => {
    const base = { worker_id: 'w1', pti_version_id: null, narrative_source: 'TYPED', device_submitted_at: new Date(), received_at: new Date(), app_version: '1.0.0', guard_ends_at: new Date() };
    mockClient.query.mockResolvedValueOnce({ rowCount: 1, rows: [{}] }).mockResolvedValueOnce({ rows: [{ id: 'a', on_date: '2026-11-20', ...base }] }).mockResolvedValueOnce({ rows: [] });
    await new PgDailyReportAdminReader({} as never, kms()).listForPatient({ patientId: 'p', from: null, to: null, withNarrative: false });
    expect(log).toEqual(['tx-open', 'tx-closed']);
  });
});
