/**
 * Relato cifrado por campo (599, DC-10): repositório e leitor do painel. Dado 100% sintético: "Prueba automática QA, sin datos reales."
 * O espião do KMS prova o que o banco recebe e o que NÃO é chamado; marcador do ciphertext = `CIFRADO-ESPIA`, do texto = `NARRATIVA-ESPIA-599`.
 */
import { PgDailyReportRepository } from '../PgDailyReportRepository';
import { PgDailyReportAdminReader } from '../PgDailyReportAdminReader';
import { NarrativeEncryptionError } from '../../application/ports/DailyReportPort';
import type { ReportContent } from '../../domain/DailyReport';

jest.mock('@shared/database/actorContext', () => ({
  withActorContext: (_pool: unknown, work: (c: unknown) => Promise<unknown>) => work(mockClient),
}));

const mockClient = { query: jest.fn() };
const TEXTO = 'Prueba automática QA, sin datos reales. NARRATIVA-ESPIA-599';
const CIFRADO = 'CIFRADO-ESPIA';

function kmsSpy(over: { encrypt?: jest.Mock; decrypt?: jest.Mock } = {}) {
  return {
    encrypt: over.encrypt ?? jest.fn().mockResolvedValue(CIFRADO),
    decrypt: over.decrypt ?? jest.fn().mockImplementation(async (c: string) => (c === CIFRADO ? TEXTO : 'outro')),
  };
}
const asKms = (k: ReturnType<typeof kmsSpy>) => k as never;

const content: ReportContent = {
  workerId: 'w1', slotId: 's1', onDate: '2026-11-20', ptiVersionId: null, narrative: TEXTO, narrativeSource: 'TYPED',
  deviceSubmittedAt: new Date('2026-11-20T20:00:00Z') as never, appVersion: '1.0.0', answers: [],
};

describe('PgDailyReportRepository — relato cifrado (599)', () => {
  beforeEach(() => mockClient.query.mockReset());

  it('encryptNarrative: encrypt ×1 por informe e devolve o retorno do espião (≠ texto)', async () => {
    const kms = kmsSpy();
    const out = await new PgDailyReportRepository({} as never, asKms(kms)).encryptNarrative(TEXTO);
    expect(kms.encrypt).toHaveBeenCalledTimes(1);
    expect(kms.encrypt).toHaveBeenCalledWith(TEXTO);
    expect(out).toBe(CIFRADO);
    expect(out).not.toBe(TEXTO);
  });

  it('INSERT só grava o ciphertext recebido: o KMS NÃO é chamado dentro da transação (encrypt = 0) e a coluna em claro não é citada (DC-20)', async () => {
    const kms = kmsSpy();
    mockClient.query.mockResolvedValue({ rows: [], rowCount: 1 });
    await new PgDailyReportRepository({} as never, asKms(kms)).run((tx) => tx.insertReport('r1', content, CIFRADO));
    expect(kms.encrypt).toHaveBeenCalledTimes(0);
    const [sql, params] = mockClient.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/narrative_encrypted/);
    expect(sql).not.toMatch(/\bnarrative\b/);
    expect(params).toContain(CIFRADO);
    expect(params).not.toContain(TEXTO);
  });

  it('encrypt devolve null → NarrativeEncryptionError("encrypt") (nunca grava em claro como plano B)', async () => {
    const kms = kmsSpy({ encrypt: jest.fn().mockResolvedValue(null) });
    await expect(new PgDailyReportRepository({} as never, asKms(kms)).encryptNarrative(TEXTO)).rejects.toBeInstanceOf(NarrativeEncryptionError);
    expect(mockClient.query).not.toHaveBeenCalled();
  });

  it('encrypt lança → NarrativeEncryptionError("encrypt") sem o texto na mensagem', async () => {
    const kms = kmsSpy({ encrypt: jest.fn().mockRejectedValue(new Error(`KMS caiu ${TEXTO}`)) });
    const err = await new PgDailyReportRepository({} as never, asKms(kms)).encryptNarrative(TEXTO).catch((e: Error) => e);
    expect(err).toBeInstanceOf(NarrativeEncryptionError);
    expect((err as NarrativeEncryptionError).operation).toBe('encrypt');
    expect((err as Error).message).not.toMatch(/NARRATIVA-ESPIA-599/);
  });

  const headRow = (over: Record<string, unknown>) => ({
    worker_id: 'w1', slot_id: 's1', on_date: '2026-11-20', pti_version_id: null, narrative: null, narrative_encrypted: null,
    narrative_source: 'TYPED', device_submitted_at: new Date(), app_version: '1.0.0', ...over,
  });

  /** `reportById` devolve o relato SELADO (a transação não chama o KMS, DC-20); `openNarrative` decifra fora dela. */
  async function lerEAbrir(repo: PgDailyReportRepository): Promise<string> {
    const stored = await repo.run((tx) => tx.reportById('r1'));
    return repo.openNarrative((stored as NonNullable<typeof stored>).narrative);
  }

  it('reportById + openNarrative: informe NOVO decifra pela coluna cifrada (decrypt ×1, só no openNarrative, texto devolvido)', async () => {
    const kms = kmsSpy();
    mockClient.query.mockResolvedValueOnce({ rows: [headRow({ narrative_encrypted: CIFRADO })] }).mockResolvedValueOnce({ rows: [] });
    const repo = new PgDailyReportRepository({} as never, asKms(kms));
    const stored = await repo.run((tx) => tx.reportById('r1'));
    expect(kms.decrypt).toHaveBeenCalledTimes(0);
    expect(await repo.openNarrative((stored as NonNullable<typeof stored>).narrative)).toBe(TEXTO);
    expect(kms.decrypt).toHaveBeenCalledTimes(1);
  });

  it('reportById + openNarrative: linha LEGADA (em claro) é lida sem chamar o KMS', async () => {
    const kms = kmsSpy();
    mockClient.query.mockResolvedValueOnce({ rows: [headRow({ narrative: TEXTO })] }).mockResolvedValueOnce({ rows: [] });
    expect(await lerEAbrir(new PgDailyReportRepository({} as never, asKms(kms)))).toBe(TEXTO);
    expect(kms.decrypt).not.toHaveBeenCalled();
  });

  it('openNarrative: KMS lançando na decifra → NarrativeEncryptionError("decrypt") sem texto nem ciphertext na mensagem', async () => {
    const kms = kmsSpy({ decrypt: jest.fn().mockRejectedValue(new Error(`Failed ${CIFRADO}`)) });
    mockClient.query.mockResolvedValueOnce({ rows: [headRow({ narrative_encrypted: CIFRADO })] }).mockResolvedValueOnce({ rows: [] });
    const err = await lerEAbrir(new PgDailyReportRepository({} as never, asKms(kms))).catch((e: Error) => e);
    expect(err).toBeInstanceOf(NarrativeEncryptionError);
    expect((err as NarrativeEncryptionError).operation).toBe('decrypt');
    expect((err as Error).message).not.toMatch(/CIFRADO-ESPIA/);
  });
});

describe('PgDailyReportAdminReader — decifra só com a célula (599, CA-2)', () => {
  beforeEach(() => mockClient.query.mockReset());

  const adminRow = (id: string, over: Record<string, unknown> = {}) => ({
    id, worker_id: 'w1', on_date: '2026-11-20', pti_version_id: null, narrative_source: 'TYPED', device_submitted_at: new Date(),
    received_at: new Date(), app_version: '1.0.0', guard_ends_at: new Date(), ...over,
  });
  /** exists → reports → answers (vazio). Devolve o SQL da consulta de informes. */
  function stub(rows: unknown[]) {
    mockClient.query.mockResolvedValueOnce({ rowCount: 1, rows: [{}] }).mockResolvedValueOnce({ rows }).mockResolvedValueOnce({ rows: [] });
  }
  const reportsSql = () => mockClient.query.mock.calls[1][0] as string;
  const args = (withNarrative: boolean) => ({ patientId: 'p1', from: null, to: null, withNarrative });

  it('SEM a célula: decrypt = 0, a query não contém `narrative` (nenhuma das duas colunas) e o texto sai null', async () => {
    const kms = kmsSpy();
    stub([adminRow('a'), adminRow('b'), adminRow('c')]);
    const out = await new PgDailyReportAdminReader({} as never, asKms(kms)).listForPatient(args(false));
    expect(kms.decrypt).toHaveBeenCalledTimes(0);
    expect(reportsSql()).not.toMatch(/\bnarrative(_encrypted)?\b/);
    expect(out?.map((r) => r.narrative)).toEqual([null, null, null]);
  });

  it('COM a célula (controle positivo): decrypt = nº de linhas cifradas, a query cita as colunas e devolve o texto', async () => {
    const kms = kmsSpy();
    stub([adminRow('a', { narrative_encrypted: CIFRADO }), adminRow('b', { narrative_encrypted: CIFRADO }), adminRow('c', { narrative_encrypted: CIFRADO })]);
    const out = await new PgDailyReportAdminReader({} as never, asKms(kms)).listForPatient(args(true));
    expect(kms.decrypt).toHaveBeenCalledTimes(3);
    expect(reportsSql()).toMatch(/\bnarrative_encrypted\b/);
    expect(out?.map((r) => r.narrative)).toEqual([TEXTO, TEXTO, TEXTO]);
  });

  it('COM a célula, linha LEGADA (em claro): devolve o texto sem chamar o KMS', async () => {
    const kms = kmsSpy();
    stub([adminRow('a', { narrative: TEXTO, narrative_encrypted: null }), adminRow('b', { narrative_encrypted: CIFRADO })]);
    const out = await new PgDailyReportAdminReader({} as never, asKms(kms)).listForPatient(args(true));
    expect(kms.decrypt).toHaveBeenCalledTimes(1);
    expect(out?.map((r) => r.narrative)).toEqual([TEXTO, TEXTO]);
  });
});
