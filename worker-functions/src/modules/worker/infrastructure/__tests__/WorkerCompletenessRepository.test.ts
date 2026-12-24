/**
 * WorkerCompletenessRepository.test.ts
 *
 * Fase 1 de openspec/changes/postulacao-documento-pendente (DD1): o
 * `GET /api/workers/me` (e o PUT de info geral, que relê pelo mesmo caminho —
 * `WorkerControllerV2Helpers.readFreshProgress`) passam a devolver os tokens
 * `doc_*` em vez do agregado `worker_documents`, pelo MESMO ponto de expansão
 * que o 403 do track-channel usa (`BlockedApplicationRepository`).
 *
 * Os testes de `readWorkerMissingFields` SEM `worker_documents` no array
 * (caminho feliz, null, erro de banco) já vivem em
 * `WorkerControllerV2Helpers.test.ts` (import direto do mesmo módulo) — não
 * duplicados aqui. Este arquivo cobre: (a) `fetchWorkerDocumentRow`, função
 * nova; (b) o ramo de expansão de `readWorkerMissingFields`, também novo.
 */

const mockReportError = jest.fn();
const mockLoggerWarn = jest.fn();
const mockLoggerChild = jest.fn().mockReturnValue({ warn: mockLoggerWarn, info: jest.fn(), debug: jest.fn() });

jest.mock('@shared/logging', () => ({
  logger: { child: (...args: unknown[]) => mockLoggerChild(...args), warn: (...args: unknown[]) => mockLoggerWarn(...args) },
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

import {
  readWorkerMissingFields,
  readWorkerMissingFieldsRaw,
  fetchWorkerDocumentRow,
} from '../WorkerCompletenessRepository';

const poolWith = (impl: jest.Mock) => ({ query: impl }) as never;

beforeEach(() => jest.clearAllMocks());

describe('fetchWorkerDocumentRow', () => {
  it('devolve a linha (profissão + URLs de documentos) quando o worker existe', async () => {
    const row = {
      profession: 'AT',
      resume_cv_url: null,
      identity_document_url: 'url',
      criminal_record_url: 'url',
      at_certificate_url: 'url',
    };
    const q = jest.fn().mockResolvedValue({ rows: [row] });

    await expect(fetchWorkerDocumentRow(poolWith(q), 'w1')).resolves.toEqual(row);

    const [sql, params] = q.mock.calls[0];
    expect(sql).toMatch(/FROM workers w/);
    expect(sql).toMatch(/LEFT JOIN worker_documents wd/);
    expect(sql).toMatch(/merged_into_id IS NULL/);
    expect(params).toEqual(['w1']);
  });

  it('worker não encontrado (ou merge órfão) → null', async () => {
    const q = jest.fn().mockResolvedValue({ rows: [] });
    await expect(fetchWorkerDocumentRow(poolWith(q), 'w1')).resolves.toBeNull();
  });
});

describe('readWorkerMissingFields — expansão de worker_documents (F13/DD1)', () => {
  it('worker_documents no array → expande pra doc_* usando fetchWorkerDocumentRow', async () => {
    const q = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ missing: ['title_certificate', 'worker_documents'] }] }) // fn_worker_missing_fields
      .mockResolvedValueOnce({
        rows: [{
          profession: 'AT',
          resume_cv_url: null,
          identity_document_url: 'url',
          criminal_record_url: 'url',
          at_certificate_url: 'url',
        }],
      }); // fetchWorkerDocumentRow

    const result = await readWorkerMissingFields(poolWith(q), 'w1');

    expect(result).toEqual(['title_certificate', 'doc_resume_cv']);
    expect(q).toHaveBeenCalledTimes(2);
  });

  it('sem worker_documents no array → NÃO faz a segunda query (só fn_worker_missing_fields)', async () => {
    const q = jest.fn().mockResolvedValueOnce({ rows: [{ missing: ['phone'] }] });
    const result = await readWorkerMissingFields(poolWith(q), 'w1');
    expect(result).toEqual(['phone']);
    expect(q).toHaveBeenCalledTimes(1);
  });

  it('fetchWorkerDocumentRow falha → não-fatal, devolve o array CRU (com worker_documents), avisa alguém', async () => {
    const q = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ missing: ['worker_documents'] }] })
      .mockRejectedValueOnce(new Error('db down no meio da expansão'));

    const result = await readWorkerMissingFields(poolWith(q), 'w1');

    // Fallback gracioso: a completude GERAL (as outras abas) não se perde por
    // causa de uma falha ao detalhar QUAL documento falta.
    expect(result).toEqual(['worker_documents']);
    expect(mockReportError).toHaveBeenCalledTimes(1);
  });

  it('fetchWorkerDocumentRow rejeita com NÃO-Error → mesmo fallback (ramo String(err))', async () => {
    const q = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ missing: ['worker_documents'] }] })
      .mockRejectedValueOnce('boom cru, não é Error');

    const result = await readWorkerMissingFields(poolWith(q), 'w1');
    expect(result).toEqual(['worker_documents']);
    expect(mockReportError).toHaveBeenCalledTimes(1);
  });

  it('worker não encontrado na expansão (fetchWorkerDocumentRow → null) → devolve worker_documents cru', async () => {
    const q = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ missing: ['worker_documents'] }] })
      .mockResolvedValueOnce({ rows: [] });

    const result = await readWorkerMissingFields(poolWith(q), 'w1');
    expect(result).toEqual(['worker_documents']);
  });

  it('C7 — o log de falha na expansão NÃO recebe o array de tokens nem a linha de documentos (conta, não lista)', async () => {
    const q = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ missing: ['title_certificate', 'worker_documents'] }] })
      .mockRejectedValueOnce(new Error('boom'));

    await readWorkerMissingFields(poolWith(q), 'w1');

    // A mensagem estática pode CITAR o nome do token ("worker_documents") —
    // isso não é lista, é rótulo fixo. O que C7 proíbe é o ARRAY de tokens (ou
    // a linha com URLs de documento) virar VALOR de algum campo do log.
    for (const call of [...mockLoggerWarn.mock.calls, ...mockLoggerChild.mock.calls]) {
      for (const arg of call) {
        const values = typeof arg === 'object' && arg !== null ? Object.values(arg) : [arg];
        for (const v of values) {
          expect(Array.isArray(v)).toBe(false);
        }
      }
    }
  });
});

describe('readWorkerMissingFields — apuração da função (os ramos não-expansão)', () => {
  it('sem linha → null ("não sei", nunca [])', async () => {
    const q = jest.fn().mockResolvedValue({ rows: [] });
    await expect(readWorkerMissingFields(poolWith(q), 'w1')).resolves.toBeNull();
  });

  it('missing null na linha → null', async () => {
    const q = jest.fn().mockResolvedValue({ rows: [{ missing: null }] });
    await expect(readWorkerMissingFields(poolWith(q), 'w1')).resolves.toBeNull();
  });

  it('erro de banco (Error) → null + reportError', async () => {
    const q = jest.fn().mockRejectedValue(new Error('db down'));
    await expect(readWorkerMissingFields(poolWith(q), 'w1')).resolves.toBeNull();
    expect(mockReportError).toHaveBeenCalledTimes(1);
  });

  it('erro de banco NÃO-Error → null + reportError (ramo String(err))', async () => {
    const q = jest.fn().mockRejectedValue('boom cru');
    await expect(readWorkerMissingFields(poolWith(q), 'w1')).resolves.toBeNull();
    expect(mockReportError).toHaveBeenCalledTimes(1);
  });
});

describe('readWorkerMissingFieldsRaw — leitor em lote (spec 131)', () => {
  it('ids vazios → mapa vazio e NENHUMA query', async () => {
    const q = jest.fn();
    const out = await readWorkerMissingFieldsRaw(poolWith(q), []);
    expect(out.size).toBe(0);
    expect(q).not.toHaveBeenCalled();
  });

  it('devolve o token CRU por id; id sem linha fica null; missing null vira null; [] é preservado', async () => {
    const q = jest.fn().mockResolvedValue({
      rows: [
        { id: 'a', missing: ['phone', 'worker_documents'] },
        { id: 'b', missing: [] },
        { id: 'c', missing: null },
      ],
    });
    const out = await readWorkerMissingFieldsRaw(poolWith(q), ['a', 'b', 'c', 'd']);

    expect(out.get('a')).toEqual(['phone', 'worker_documents']);
    expect(out.get('b')).toEqual([]);
    expect(out.get('c')).toBeNull();
    expect(out.get('d')).toBeNull();
    expect(q).toHaveBeenCalledTimes(1);
    expect(q.mock.calls[0][1]).toEqual([['a', 'b', 'c', 'd']]);
  });

  it('erro de banco (Error) → todos null, reportError, log só com contagem', async () => {
    const q = jest.fn().mockRejectedValue(new Error('db down'));
    const out = await readWorkerMissingFieldsRaw(poolWith(q), ['a', 'b']);

    expect(out.get('a')).toBeNull();
    expect(out.get('b')).toBeNull();
    expect(mockReportError).toHaveBeenCalledTimes(1);
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.objectContaining({ count: 2 }));
  });

  it('erro de banco NÃO-Error → todos null (ramo String(err))', async () => {
    const q = jest.fn().mockRejectedValue('boom cru');
    const out = await readWorkerMissingFieldsRaw(poolWith(q), ['a']);
    expect(out.get('a')).toBeNull();
    expect(mockReportError).toHaveBeenCalledTimes(1);
  });
});
