/**
 * PublicVacancyController.test.ts
 *
 * Cenários cobertos:
 *   1. 200 — vaga encontrada, retorna apenas campos não-sensíveis
 *   2. 404 — vaga não encontrada (zero rows)
 *   3. 404 — vaga soft-deleted (deleted_at IS NOT NULL) → query filtra, retorna 0 rows
 *   4. 500 — erro de banco de dados
 *   5. Dados sensíveis do paciente ausentes (nome, diagnóstico, insurance não expostos)
 */

const mockQuery = jest.fn();
const mockLoggerWarn = jest.fn();
const mockReportError = jest.fn();

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue({
        query: mockQuery,
      }),
    }),
  },
}));

jest.mock('@shared/logging', () => ({
  ...jest.requireActual('@shared/logging'),
  reportError: (...a: unknown[]) => mockReportError(...a),
  logger: { info: jest.fn(), warn: (...a: unknown[]) => mockLoggerWarn(...a), error: jest.fn() },
}));

import { vagaPublicavelSql } from '../../../domain/vacancyPublication';
import { PublicVacancyController } from '../PublicVacancyController';
import { Request, Response } from 'express';
import { TEXTO_CLINICO, esperaSemVazamentoClinico } from '../../../__tests__/guardaVazamentoClinico';
import { DiagnosisSource } from '@modules/diagnosis/domain/DiagnosisSource';
import type { PatientDiagnosisService } from '@modules/diagnosis/application/PatientDiagnosisService';
import * as logging from '@shared/logging';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function mockReqRes(params: Record<string, string> = {}): [Request, Response] {
  const req = { params, query: {}, body: {} } as unknown as Request;
  const res = {
    json: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as Response;
  return [req, res];
}

const VACANCY_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

/**
 * semaforo-da-vaga F4: "publicável" tem um dono (`vacancyPublication.ts`) e a página serve "publicável OU DE_BAJA". Nenhuma lista de
 * status vai como parâmetro: o SQL carrega a regra gerada, e a única lista literal aqui é a do que o dono tira do ar.
 */
const DONO_DE_PUBLICAVEL = vagaPublicavelSql('jp', 'p', { incluirTeste: true });

/**
 * A LISTA DE PERMISSÃO da resposta pública, escrita por extenso de propósito.
 *
 * Antes o controller devolvia a linha crua (`res.json({ data: row })`), então o que a rota
 * expunha era decidido pelo SELECT — e uma coluna nova ia ao ar sozinha. Esta lista é o
 * contrato: acrescentar campo à resposta obriga a passar por aqui, e quem passar tem de
 * justificar que o campo não é clínico.
 */
const CAMPOS_PUBLICOS = [
  'id', 'case_number', 'vacancy_number', 'title', 'status', 'is_disabled', 'service_type',
  'required_professions', 'required_sex', 'age_range_min', 'age_range_max',
  'worker_attributes', 'schedule', 'schedule_days_hours', 'salary_text',
  'talentum_description', 'can_apply', 'patient_zone', 'country', 'created_at',
  'diagnosisLabel',
  // estado-automatico-do-paciente F2 (D3): a página pública mostra SÓ o ciclo de vida — `patient_status` NUNCA sai aqui.
  'lifecycle',
].sort();

function makeVacancyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: VACANCY_ID,
    case_number: 42,
    vacancy_number: 1,
    title: 'CASO 42',
    status: 'SEARCHING',
    service_type: ['AT'],
    required_professions: ['psicopedagogo'],
    required_sex: null,
    age_range_min: 5,
    age_range_max: 12,
    worker_attributes: null,
    schedule: 'manana',
    schedule_days_hours: null,
    salary_text: '$1000/h',
    talentum_description: 'Buscamos AT con experiencia en TEA.',
    can_apply: true,
    country: 'AR',
    created_at: '2025-01-01T00:00:00Z',
    patient_zone: 'Palermo',
    ...overrides,
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

const PATIENT_ID = '11111111-2222-3333-4444-555555555555';
const TITULO_SINTETICO = 'Diagnóstico sintético QA';

/** Serviço fake no formato real do domínio, com código/URI sintéticos que NÃO podem sair. */
function fakeDiagnosisService(diagnoses: Record<string, unknown>[] | Error): {
  service: PatientDiagnosisService;
  listForPatient: jest.Mock;
} {
  const listForPatient = jest.fn(async () => {
    if (diagnoses instanceof Error) throw diagnoses;
    return { found: true, diagnoses };
  });
  return { service: { listForPatient } as unknown as PatientDiagnosisService, listForPatient };
}

const cid = (o: Record<string, unknown> = {}) => ({
  id: 'dddddddd-0000-0000-0000-000000000001',
  conceptTitle: TITULO_SINTETICO,
  conceptLanguage: 'es',
  conceptCode: 'ZZ99.Z',
  conceptUri: 'https://sintetico.invalid/entity/ZZ99Z',
  source: DiagnosisSource.PANEL,
  isPrimary: true,
  active: true,
  ...o,
});

describe('PublicVacancyController.getById', () => {
  let controller: PublicVacancyController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new PublicVacancyController();
  });

  it('returns 200 with vacancy data when found by UUID', async () => {
    const row = makeVacancyRow();
    mockQuery.mockResolvedValueOnce({ rows: [row] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('jp.id = $1');
    expect(sql).toContain('jp.deleted_at IS NULL');
    expect(params).toEqual([VACANCY_ID]);

    expect(res.status).toHaveBeenCalledWith(200);
    const data = (res.json as jest.Mock).mock.calls[0][0].data;
    // A resposta é uma PROJEÇÃO explícita, não mais a linha crua do banco: o conjunto de
    // chaves é o contrato, e é ele que impede campo novo de vazar sem decisão.
    expect(Object.keys(data).sort()).toEqual(CAMPOS_PUBLICOS);
    expect(data.id).toBe(row.id);
    expect(data.title).toBe(row.title);
  });

  it.each([
    ['horário efetivo vence o texto legado', [{ dayOfWeek: 1, startTime: '09:00', endTime: '12:00' }], 'Lunes 09:00-12:00'],
    ['só texto legado → mostra o legado', null, 'Texto legado 08-14'],
  ])('schedule_days_hours: %s', async (_n, schedule, esperado) => {
    mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ schedule, schedule_days_hours: 'Texto legado 08-14' })] });
    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);
    expect((res.json as jest.Mock).mock.calls[0][0].data.schedule_days_hours).toBe(esperado);
  });

  it('returns 200 with vacancy data when found by slug (caso{N}-{N})', async () => {
    const row = makeVacancyRow();
    mockQuery.mockResolvedValueOnce({ rows: [row] });

    const [req, res] = mockReqRes({ id: 'caso42-1' });
    await controller.getById(req, res);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('jp.case_number = $1');
    expect(sql).toContain('jp.vacancy_number = $2');
    expect(sql).toContain('jp.deleted_at IS NULL');
    expect(params).toEqual([42, 1]);

    expect(res.status).toHaveBeenCalledWith(200);
    const data = (res.json as jest.Mock).mock.calls[0][0].data;
    expect(Object.keys(data).sort()).toEqual(CAMPOS_PUBLICOS);
    expect(data.case_number).toBe(row.case_number);
  });

  // ══════════════════════════════════════════════════════════════════════════
  // T066 (spec 027 Fase 6) — slug tolera formato antigo E novo (prefixo EN,
  // separador "#"), sem quebrar URL antiga já publicada; slug inválido (mas
  // parecido) loga distinto do 404 intencional de vaga não publicável.
  // ══════════════════════════════════════════════════════════════════════════
  describe('T066 — slug antigo, novo e inválido', () => {
    it('slug ANTIGO "caso{N}-{M}" continua funcionando (URL já publicada não quebra)', async () => {
      const row = makeVacancyRow();
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const [req, res] = mockReqRes({ id: 'caso729-5568' });
      await controller.getById(req, res);

      const [sql, params] = mockQuery.mock.calls[0];
      expect(sql).toContain('jp.case_number = $1');
      expect(sql).toContain('jp.vacancy_number = $2');
      expect(params).toEqual([729, 5568]);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockLoggerWarn).not.toHaveBeenCalled();
    });

    // Literal "casoEN1234-1" — de propósito o MESMO literal que o teste irmão do
    // VacancySocialLinksCard (enlite-frontend) prova que o preview do card GERA
    // (case_number=1234, vacancyNumber=1) — ver T062-resto. Ligação pelo literal,
    // não por import: são pacotes diferentes.
    it('slug NOVO "casoEN{N}-{M}" (prefixo EN, separador "-") resolve para o mesmo par', async () => {
      const row = makeVacancyRow();
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const [req, res] = mockReqRes({ id: 'casoEN1234-1' });
      await controller.getById(req, res);

      const [sql, params] = mockQuery.mock.calls[0];
      expect(sql).toContain('jp.case_number = $1');
      expect(sql).toContain('jp.vacancy_number = $2');
      expect(params).toEqual([1234, 1]);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockLoggerWarn).not.toHaveBeenCalled();
    });

    it('slug NOVO com separador "#" ("caso{N}#{M}") também resolve', async () => {
      const row = makeVacancyRow();
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const [req, res] = mockReqRes({ id: 'caso729#03' });
      await controller.getById(req, res);

      const [, params] = mockQuery.mock.calls[0];
      expect(params).toEqual([729, 3]);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('slug INVÁLIDO (parece slug mas não casa nenhum formato) — 404 igual ao intencional, mas loga distinto', async () => {
      // "casoXX-01" não tem dígitos no lugar do case_number: não é slug nem uuid → 404 sem ir ao banco.
      const [req, res] = mockReqRes({ id: 'casoXX-01' });
      await controller.getById(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Vacancy not found' });

      // ⚠️ O que distingue este 404 do 404 intencional (vaga que existe mas não é
      // publicável) é este log — sem ele, os dois são indistinguíveis por fora.
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({
          msg: expect.stringContaining('slug-like id'),
          id: 'casoXX-01',
        }),
      );

      expect(mockQuery).not.toHaveBeenCalled();
    });

    it.each(['vacancy-search-results.aspx', 'job-1', 'caso2147483648-1', 'caso1-2147483648'])('endereço que não existe no banco (%s) → 404 sem ir ao banco', async (id) => {
      // No Postgres real, `jp.id = 'job-1'` lança 22P02 e a rota respondia 500.
      mockQuery.mockRejectedValueOnce(new Error('invalid input syntax for type uuid'));

      const [req, res] = mockReqRes({ id });
      await controller.getById(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(mockQuery).not.toHaveBeenCalled();
      mockQuery.mockReset();
    });

    it('id que NÃO parece slug (uuid real) não loga o aviso do T066, mesmo em 404', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(mockLoggerWarn).not.toHaveBeenCalled();
    });
  });

  // ── Change baja-vacante-por-servico ──────────────────────────────────────────
  describe('DE_BAJA — serviço contratado deu baixa na vaga ligada', () => {
    it('vaga DE_BAJA responde 200 com is_disabled:true (não 404) — link direto continua servindo', async () => {
      const row = makeVacancyRow({ status: 'DE_BAJA' });
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const data = (res.json as jest.Mock).mock.calls[0][0].data;
      expect(data.status).toBe('DE_BAJA');
      expect(data.is_disabled).toBe(true);
    });

    it('vaga com status publicável normal responde is_disabled:false', async () => {
      const row = makeVacancyRow({ status: 'SEARCHING' });
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      const data = (res.json as jest.Mock).mock.calls[0][0].data;
      expect(data.is_disabled).toBe(false);
    });

    it('o WHERE permite DE_BAJA SEM passar pela regra de publicável (OR jp.status = \'DE_BAJA\' fica antes dela)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ status: 'DE_BAJA' })] });
      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      const [sql] = mockQuery.mock.calls[0];
      expect(sql).toContain("jp.status = 'DE_BAJA' OR (jp.deleted_at IS NULL");
    });
  });

  it('returns 404 when vacancy not found', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Vacancy not found' });
  });

  it('returns 404 for soft-deleted vacancy (query filters deleted_at)', async () => {
    // The WHERE clause includes deleted_at IS NULL, so the DB returns 0 rows
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toContain('deleted_at IS NULL');
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 500 on database error', async () => {
    mockQuery.mockRejectedValueOnce(new Error('connection refused'));

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Failed to fetch vacancy' });
  });

  it('F6: vaga com serviço — a faixa vem da BANDA do serviço (mapeamento em TS), a coluna auxiliar não sai e o SQL não lê a cópia', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [makeVacancyRow({ age_range_min: null, age_range_max: null, effective_provider_age_band: 'AGE_30_45' })],
    });
    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);
    const body = (res.json as jest.Mock).mock.calls[0][0];
    expect(body.data.age_range_min).toBe(30);
    expect(body.data.age_range_max).toBe(44);
    expect(body.data).not.toHaveProperty('effective_provider_age_band');
    const [sql] = mockQuery.mock.calls[0];
    expect(sql).toContain('pcs_eff.provider_age_band');
    expect(sql).not.toMatch(/\bjp\.age_range_m(in|ax),/);
  });

  it('F6: vaga manual (sem banda) devolve a própria faixa', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ effective_provider_age_band: null })] });
    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);
    const body = (res.json as jest.Mock).mock.calls[0][0];
    expect(body.data.age_range_min).toBe(5);
    expect(body.data.age_range_max).toBe(12);
  });

  it('SQL query selects all expected columns (catches missing column bugs)', async () => {
    const row = makeVacancyRow();
    mockQuery.mockResolvedValueOnce({ rows: [row] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    const [sql] = mockQuery.mock.calls[0];
    const expectedColumns = [
      'jp.id',
      'jp.case_number',
      'jp.vacancy_number',
      'jp.title',
      'jp.status',
      // as duas colunas clínicas saíram desta lista em 25/08/2026 — ver a guarda de fronteira
      'p.service_type AS service_type',
      'jp.required_professions',
      'jp.required_sex',
      'AS age_range_min',
      'AS age_range_max',
      'AS effective_provider_age_band',
      'jp.worker_attributes',
      'jp.schedule',
      'jp.schedule_days_hours',
      'jp.salary_text',
      'jp.talentum_description',
      'FROM prescreening_questionnaire_load pql WHERE pql.job_posting_id = jp.id)',
      'AS can_apply',
      'jp.country',
      'jp.created_at',
    ];

    for (const col of expectedColumns) {
      expect(sql).toContain(col);
    }
  });

  it('normalizes Gemini schedule format (array) to frontend format (object by day)', async () => {
    const geminiSchedule = [
      { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
      { dayOfWeek: 1, startTime: '14:00', endTime: '17:00' },
      { dayOfWeek: 3, startTime: '10:00', endTime: '15:00' },
    ];
    const row = makeVacancyRow({ schedule: geminiSchedule });
    mockQuery.mockResolvedValueOnce({ rows: [row] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    const data = (res.json as jest.Mock).mock.calls[0][0].data;
    expect(data.schedule).toEqual({
      lunes: [
        { start: '09:00', end: '13:00' },
        { start: '14:00', end: '17:00' },
      ],
      miercoles: [{ start: '10:00', end: '15:00' }],
    });
  });

  it('passes through object schedule format (manual admin creation) as-is', async () => {
    const objectSchedule = { lunes: [{ start: '08:00', end: '12:00' }] };
    const row = makeVacancyRow({ schedule: objectSchedule });
    mockQuery.mockResolvedValueOnce({ rows: [row] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    const data = (res.json as jest.Mock).mock.calls[0][0].data;
    expect(data.schedule).toEqual(objectSchedule);
  });

  it('normalizes null/undefined schedule to null', async () => {
    const row = makeVacancyRow({ schedule: null });
    mockQuery.mockResolvedValueOnce({ rows: [row] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    const data = (res.json as jest.Mock).mock.calls[0][0].data;
    expect(data.schedule).toBeNull();
  });

  it('returns service_type (patient device/service array) in the response', async () => {
    const row = makeVacancyRow({ service_type: ['CAREGIVER'] });
    mockQuery.mockResolvedValueOnce({ rows: [row] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    const data = (res.json as jest.Mock).mock.calls[0][0].data;
    expect(data.service_type).toEqual(['CAREGIVER']);
  });

  it('does not expose sensitive patient fields', async () => {
    const row = makeVacancyRow();
    mockQuery.mockResolvedValueOnce({ rows: [row] });

    const [req, res] = mockReqRes({ id: VACANCY_ID });
    await controller.getById(req, res);

    const [sql] = mockQuery.mock.calls[0];

    // PII fields must not appear in the SELECT
    expect(sql).not.toMatch(/p\.first_name/);
    expect(sql).not.toMatch(/p\.last_name/);
    expect(sql).not.toMatch(/p\.insurance/);

    // ⚠️ INVERTIDO em 25/08/2026. Estava assim, e era a régua protegendo o defeito:
    //     // diagnosis exposed only as anonymized 'pathologies' alias
    //     expect(sql).toContain('p.diagnosis AS pathologies');
    // Apelido não anonimiza: medido, `patients.diagnosis` tem 156 valores distintos para 184
    // pacientes (85%) e saía junto de `patient_zone`. Quem consertasse a rota reprovava aqui.
    expect(sql).not.toMatch(/p\.diagnosis/);

    // Coarse location: bairro + cidade + província (estruturado de pa.*, fallback pra texto-livre)
    expect(sql).toContain('pa.neighborhood');
    expect(sql).toContain('p.zone_neighborhood');
    expect(sql).toContain('pa.city');
    expect(sql).toContain('pa.state');
    expect(sql).toContain('patient_zone');

    // Endereço completo nunca é exposto
    expect(sql).not.toMatch(/pa\.address_formatted/);
    expect(sql).not.toMatch(/pa\.address_raw/);
    expect(sql).not.toMatch(/pa\.complement/);
    expect(sql).not.toMatch(/pa\.lat/);
    expect(sql).not.toMatch(/pa\.lng/);
  });

  // ══════════════════════════════════════════════════════════════════════════
  // GUARDA DE FRONTEIRA (C3/C4 do parecer do `lex`, 25/08/2026)
  //
  // Estes testes NÃO afirmam sobre a lista de campos que eu lembrei de checar — foi assim que o
  // vazamento reincidiu três vezes no PR #249, cada vez por um caminho novo. Eles afirmam sobre
  // o que ATRAVESSA a fronteira: o corpo inteiro da resposta, serializado.
  //
  // ⚠️ O teste que existia aqui antes fazia `expect(sql).toContain('p.diagnosis AS pathologies')`,
  // com o comentário "diagnosis exposed only as anonymized 'pathologies' alias". Ele TRAVAVA o
  // defeito: quem consertasse reprovava. Apelido não é anonimização — medido, o campo tem 156
  // valores distintos para 184 pacientes.
  // ══════════════════════════════════════════════════════════════════════════
  describe('guarda de fronteira — dado clínico não atravessa', () => {
    it('o corpo da resposta não contém dado clínico, mesmo se o banco devolver a coluna', async () => {
      // A fixture carrega texto clínico REAL e finge que o banco devolveu as duas colunas
      // proibidas — é o cenário "alguém acrescentou a coluna ao SELECT e ninguém percebeu".
      // A projeção por lista de permissão tem de barrar, sem depender do SQL estar certo.
      const row = makeVacancyRow({
        diagnosis: TEXTO_CLINICO,
        pathologies: TEXTO_CLINICO,
        dependency_level: 'TOTAL',
      });
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      const body = (res.json as jest.Mock).mock.calls[0][0];
      esperaSemVazamentoClinico(body);
      expect(body.data).not.toHaveProperty('pathologies');
      expect(body.data).not.toHaveProperty('diagnosis');
      expect(body.data).not.toHaveProperty('dependency_level');
    });

    it('o SQL não pede as colunas clínicas', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      const [sql] = mockQuery.mock.calls[0];
      expect(sql).not.toMatch(/p\.diagnosis/);
      expect(sql).not.toMatch(/dependency_level/);
    });

    it('a rota só responde por vaga publicável OU DE_BAJA — o SQL carrega a regra do dono, não uma lista de status', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      const [sql, params] = mockQuery.mock.calls[0];
      expect(sql).toMatch(/is_draft\s*=\s*false/);
      expect(sql).toContain(`(jp.status = 'DE_BAJA' OR ${DONO_DE_PUBLICAVEL})`);
      // CLOSED, ON_HOLD, SUSPENDED e o paciente pausado saem pela regra do dono; nada vai como parâmetro de status.
      expect(sql).toContain("jp.status NOT IN ('DE_BAJA', 'CLOSED', 'ON_HOLD', 'SUSPENDED')");
      expect(sql).toContain("COALESCE(p.status, '') NOT IN ('ON_HOLD', 'SUSPENDED', 'ALTA', 'DISCHARGED')");
      expect(params).toEqual([VACANCY_ID]);
    });

    it('a vaga de TESTE abre na página (opção incluirTeste do mesmo dono — o comportamento de antes): o SQL da rota não filtra is_test', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      const [sql] = mockQuery.mock.calls[0];
      expect(sql).not.toContain('is_test');
      expect(vagaPublicavelSql('jp', 'p')).toContain('jp.is_test = false'); // o padrão (feed, raio, Luz) continua excluindo teste
    });

    it('o número de params acompanha o formato do id (slug tem 2, uuid tem 1): sem placeholder de status', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      const [req, res] = mockReqRes({ id: 'caso42-1' });
      await controller.getById(req, res);

      const [sql, params] = mockQuery.mock.calls[0];
      expect(params).toEqual([42, 1]);          // case_number, vacancy_number
      expect(sql).not.toMatch(/\$3/);
    });

    // Spec 013, bloco C (lex C-b2/C-c.3): professional_profile (perfil buscado, texto clínico
    // livre do SERVIÇO) e hourly_value (preço do contrato) NUNCA podem sair aqui — nem o SQL
    // pede as colunas, nem a projeção de permissão as repassaria se o banco devolvesse a linha
    // contaminada (cenário "alguém fez JOIN em patient_contracted_services e esqueceu").
    it('professional_profile e hourly_value do serviço contratado não atravessam, mesmo se o banco devolver as colunas', async () => {
      const row = makeVacancyRow({
        professional_profile: TEXTO_CLINICO,
        hourly_value: 999999,
      });
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await controller.getById(req, res);

      const body = (res.json as jest.Mock).mock.calls[0][0];
      esperaSemVazamentoClinico(body);
      expect(body.data).not.toHaveProperty('professional_profile');
      expect(body.data).not.toHaveProperty('hourly_value');
      expect(JSON.stringify(body)).not.toContain('999999');

      const [sql] = mockQuery.mock.calls[0];
      expect(sql).not.toMatch(/professional_profile/);
      expect(sql).not.toMatch(/hourly_value/);
      // Atualizado pela change baja-vacante-por-servico: `patient_contracted_services` passou a
      // aparecer no SQL de propósito (cinto de segurança — EXISTS no WHERE, não JOIN no SELECT),
      // mas só com `pcs.id`/`pcs.active`, nenhuma coluna clínica ou de preço. A guarda continua
      // sendo sobre o VAZAMENTO (professional_profile/hourly_value acima), não sobre o nome da
      // tabela nunca aparecer — por isso ela agora prova a forma exata da referência permitida.
      const pcsRefs = sql.match(/patient_contracted_services[^)]*\)/g) ?? [];
      expect(pcsRefs.length).toBeGreaterThan(0);
      for (const ref of pcsRefs) {
        expect(ref).not.toMatch(/professional_profile|hourly_value|SELECT \*/);
      }
      expect(sql).toContain('pcs_pub.id = jp.contracted_service_id');
      expect(sql).toContain('pcs_pub.active = false');
    });
  });
  // ══════════════════════════════════════════════════════════════════════════
  // Spec 042 (D473) — `diagnosisLabel`: só o NOME de catálogo, nada além.
  // ══════════════════════════════════════════════════════════════════════════
  describe('spec 042 — diagnosisLabel', () => {
    const CHAVES_PROIBIDAS = [
      'diagnosis', 'dependency_level', 'diagnoses', 'concept_code', 'conceptCode', 'concept_uri',
      'conceptUri', 'isPrimary', 'source', 'catalogRelease', 'patient_id', 'patientId',
      'patient_status', 'patientStatus', 'redacted', // D3: a página pública nunca mostra o estado do paciente
    ];

    it('A3: chaves exatas de data + corpo sem código, URI, patient_id nem texto livre; SQL sem patient_diagnoses/concept_', async () => {
      const { service, listForPatient } = fakeDiagnosisService([cid()]);
      const c = new PublicVacancyController(service);
      const row = makeVacancyRow({
        patient_id: PATIENT_ID,
        diagnosis: TEXTO_CLINICO,
        pathologies: TEXTO_CLINICO,
        dependency_level: 'TOTAL',
        concept_code: 'ZZ99.Z',
      });
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await c.getById(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(listForPatient).toHaveBeenCalledWith(PATIENT_ID);
      const body = (res.json as jest.Mock).mock.calls[0][0];
      expect(Object.keys(body.data).sort()).toEqual(CAMPOS_PUBLICOS);
      expect(body.data.diagnosisLabel).toBe(TITULO_SINTETICO);
      for (const k of CHAVES_PROIBIDAS) expect(body.data).not.toHaveProperty(k);

      const serial = JSON.stringify(body);
      expect(serial).not.toContain('ZZ99');
      expect(serial).not.toContain('sintetico.invalid');
      expect(serial).not.toContain(PATIENT_ID);
      esperaSemVazamentoClinico(body);

      const [sql] = mockQuery.mock.calls[0];
      expect(sql).not.toMatch(/patient_diagnoses/);
      expect(sql).not.toMatch(/concept_/);
      expect(mockQuery).toHaveBeenCalledTimes(1);
    });

    it('A4: texto livre na linha + serviço sem CID → diagnosisLabel null, nunca o texto livre', async () => {
      const { service } = fakeDiagnosisService([]);
      const c = new PublicVacancyController(service);
      mockQuery.mockResolvedValueOnce({
        rows: [makeVacancyRow({ patient_id: PATIENT_ID, diagnosis: TEXTO_CLINICO })],
      });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await c.getById(req, res);

      const body = (res.json as jest.Mock).mock.calls[0][0];
      expect(body.data.diagnosisLabel).toBeNull();
      esperaSemVazamentoClinico(body);
    });

    it('vaga sem paciente → diagnosisLabel null sem chamar o serviço', async () => {
      const { service, listForPatient } = fakeDiagnosisService([cid()]);
      const c = new PublicVacancyController(service);
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ patient_id: null })] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await c.getById(req, res);

      expect((res.json as jest.Mock).mock.calls[0][0].data.diagnosisLabel).toBeNull();
      expect(listForPatient).not.toHaveBeenCalled();
    });

    it('A5 bulkhead: serviço lança → 200, diagnosisLabel null, reportError só com vacancyId, rótulo fora de log', async () => {
      const reportSpy = mockReportError;
      const consoleErr = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const { service } = fakeDiagnosisService(new Error('catálogo fora do ar'));
      const c = new PublicVacancyController(service);
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ patient_id: PATIENT_ID })] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await c.getById(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect((res.json as jest.Mock).mock.calls[0][0].data.diagnosisLabel).toBeNull();
      expect(reportSpy).toHaveBeenCalledTimes(1);
      expect(reportSpy.mock.calls[0][1]).toEqual({
        source: 'PublicVacancyController:diagnosisLabel',
        vacancyId: VACANCY_ID,
      });
      expect(JSON.stringify([reportSpy.mock.calls, consoleErr.mock.calls, mockLoggerWarn.mock.calls])).not.toContain(PATIENT_ID);
      consoleErr.mockRestore();
    });

    it('A5 caminho feliz: o título não vai a logger nem console', async () => {
      const consoleErr = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      const { service } = fakeDiagnosisService([cid()]);
      const c = new PublicVacancyController(service);
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ patient_id: PATIENT_ID })] });

      const [req, res] = mockReqRes({ id: VACANCY_ID });
      await c.getById(req, res);

      const logging_ = JSON.stringify([
        mockLoggerWarn.mock.calls,
        (logging.logger.info as jest.Mock).mock.calls,
        (logging.logger.error as jest.Mock).mock.calls,
        consoleErr.mock.calls,
        consoleLog.mock.calls,
      ]);
      expect(logging_).not.toContain(TITULO_SINTETICO);
      consoleErr.mockRestore();
      consoleLog.mockRestore();
    });
  });
});
