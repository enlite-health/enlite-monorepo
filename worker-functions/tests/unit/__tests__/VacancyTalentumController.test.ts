/**
 * VacancyTalentumController — Unit Tests
 *
 * Validates: prescreening config CRUD (validation, transaction,
 * response mapping), publish/unpublish delegation, and error handling.
 */

// ── Mocks ────────────────────────────────────────────────────────────

const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockConnect = jest.fn().mockResolvedValue({
  query: mockClientQuery,
  release: jest.fn(),
});
const mockPool = { query: mockQuery, connect: mockConnect };

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: () => ({ getPool: () => mockPool }),
  },
}));

const mockPublish = jest.fn();
const mockUnpublish = jest.fn();
const mockGenerateDescription = jest.fn();
const mockGenerateDescriptionPreview = jest.fn();
const mockGenerateFromVacancyData = jest.fn();
const mockPropagate = jest.fn();

jest.mock('@modules/integration', () => ({
  PublishVacancyToTalentumUseCase: jest.fn().mockImplementation(() => ({
    publish: mockPublish,
    unpublish: mockUnpublish,
  })),
  PublishError: class PublishError extends Error {
    constructor(public statusCode: number, message: string) {
      super(message);
      this.name = 'PublishError';
    }
  },
  SyncTalentumVacanciesUseCase: jest.fn().mockImplementation(() => ({
    execute: jest.fn().mockResolvedValue({ total: 0, updated: 0, created: 0, skipped: 0, errors: [] }),
  })),
  SyncVacancyContentToTalentumUseCase: jest.fn().mockImplementation(() => ({ propagate: mockPropagate })),
  TalentumDescriptionService: jest.fn().mockImplementation(() => ({
    generateDescription: mockGenerateDescription,
    generateDescriptionPreview: mockGenerateDescriptionPreview,
  })),
  GeminiVacancyParserService: jest.fn().mockImplementation(() => ({
    generateFromVacancyData: mockGenerateFromVacancyData,
  })),
  GeminiApiError: class GeminiApiError extends Error {
    constructor(public status: number, public body: string) {
      super(`Gemini API error ${status}: ${body}`);
      this.name = 'GeminiApiError';
    }
    get isTransient(): boolean {
      return this.status === 429 || (this.status >= 500 && this.status <= 599);
    }
  },
}));

import { QuestionnaireLoadFailedError } from '../../../src/modules/integration/ports/VacancyPublishedPort';
import { VacancyTalentumController } from '../../../src/modules/matching/interfaces/controllers/VacancyTalentumController';

// ── Helpers ──────────────────────────────────────────────────────────

function mockReq(body: any = {}, params: any = {}): any {
  return { body, params };
}

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

// ── Tests ────────────────────────────────────────────────────────────

describe('VacancyTalentumController', () => {
  let controller: VacancyTalentumController;
  const mockLoadIfPublished = jest.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    mockLoadIfPublished.mockClear();
    mockQuery.mockReset();
    mockClientQuery.mockReset();
    mockConnect.mockReset();
    mockConnect.mockResolvedValue({ query: mockClientQuery, release: jest.fn() });
    mockClientQuery.mockResolvedValue({ rows: [] });
    mockPublish.mockReset();
    mockUnpublish.mockReset();
    mockGenerateDescription.mockReset();
    mockGenerateDescriptionPreview.mockReset();
    mockGenerateFromVacancyData.mockReset();
    mockPropagate.mockReset();
    mockPropagate.mockResolvedValue({ status: 'NOT_PUBLISHED' });
    controller = new VacancyTalentumController((() => ({
      descService: { generateDescriptionPreview: mockGenerateDescriptionPreview },
      parserService: { generateFromVacancyData: mockGenerateFromVacancyData },
    })) as never, { loadIfPublished: mockLoadIfPublished });
  });

  // ── savePrescreeningConfig ───────────────────────────────────────

  describe('savePrescreeningConfig', () => {
    const validQuestions = [
      { question: 'Experiencia?', desiredResponse: 'Si, 2 anos', weight: 8 },
      { question: 'Disponibilidad?', desiredResponse: 'Lunes a viernes', weight: 6 },
    ];
    const validFaq = [
      { question: 'Que ofrece Enlite?', answer: 'Marco profesional' },
    ];

    it('validates question text is required', async () => {
      const req = mockReq(
        { questions: [{ question: '', desiredResponse: 'x', weight: 5 }] },
        { id: 'v-1' },
      );
      const res = mockRes();

      await controller.savePrescreeningConfig(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining('questions[0].question') }),
      );
    });

    it('validates desiredResponse is required', async () => {
      const req = mockReq(
        { questions: [{ question: 'Q', desiredResponse: '', weight: 5 }] },
        { id: 'v-1' },
      );
      const res = mockRes();

      await controller.savePrescreeningConfig(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining('desiredResponse') }),
      );
    });

    it('validates weight must be 1-10', async () => {
      const req = mockReq(
        { questions: [{ question: 'Q', desiredResponse: 'R', weight: 15 }] },
        { id: 'v-1' },
      );
      const res = mockRes();

      await controller.savePrescreeningConfig(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining('weight') }),
      );
    });

    it('deletes old questions and FAQ in transaction before inserting new', async () => {
      mockClientQuery.mockResolvedValue({ rows: [] });
      mockQuery.mockResolvedValue({ rows: [] });

      const req = mockReq({ questions: validQuestions, faq: validFaq }, { id: 'v-1' });
      const res = mockRes();

      await controller.savePrescreeningConfig(req, res);

      // Transaction: BEGIN, DELETE questions, DELETE faq, INSERT questions (×2), INSERT faq (×1),
      //   logEventSafe (SAVEPOINT + INSERT audit + RELEASE), COMMIT
      const calls = mockClientQuery.mock.calls.map((c: unknown[]) => c[0] as string);
      expect(calls[0]).toBe('BEGIN');
      expect(calls[1]).toContain('pg_advisory_xact_lock'); // spec 120: trava logo após o BEGIN
      expect(calls[2]).toContain('DELETE FROM job_posting_prescreening_questions');
      expect(calls[3]).toContain('DELETE FROM job_posting_prescreening_faq');
      // INSERTs for 2 questions + 1 FAQ
      expect(calls[4]).toContain('INSERT INTO job_posting_prescreening_questions');
      expect(calls[5]).toContain('INSERT INTO job_posting_prescreening_questions');
      expect(calls[6]).toContain('INSERT INTO job_posting_prescreening_faq');
      // After audit SAVEPOINT queries, COMMIT must appear somewhere in the calls
      const commitIdx = calls.lastIndexOf('COMMIT');
      expect(commitIdx).toBeGreaterThan(6);
    });

    it('spec 118 DF-8: após o commit chama loadIfPublished 1× com o id; validação 400 não chama', async () => {
      mockClientQuery.mockResolvedValue({ rows: [] });
      mockQuery.mockResolvedValue({ rows: [] });
      await controller.savePrescreeningConfig(mockReq({ questions: validQuestions, faq: validFaq }, { id: 'v-1' }), mockRes());
      expect(mockLoadIfPublished).toHaveBeenCalledTimes(1);
      expect(mockLoadIfPublished).toHaveBeenCalledWith('v-1');

      mockLoadIfPublished.mockClear();
      await controller.savePrescreeningConfig(mockReq({ questions: [{ question: '', desiredResponse: 'x', weight: 5 }] }, { id: 'v-2' }), mockRes());
      expect(mockLoadIfPublished).not.toHaveBeenCalled();
    });

    it('spec 120: `questions` ausente → 400 e nem abre transação', async () => {
      const res = mockRes();
      await controller.savePrescreeningConfig(mockReq({ faq: validFaq }, { id: 'v-1' }), res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockConnect).not.toHaveBeenCalled();
      expect(mockLoadIfPublished).not.toHaveBeenCalled();
    });

    it('spec 120: `[]` → 200 e NÃO carrega (sem recibo)', async () => {
      mockQuery.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await controller.savePrescreeningConfig(mockReq({ questions: [], faq: [] }, { id: 'v-1' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockLoadIfPublished).not.toHaveBeenCalled();
    });

    it('spec 120: carga falha → 502 QUESTIONNAIRE_LOAD_FAILED com mensagem es + pt-BR (o banco já gravou)', async () => {
      mockQuery.mockResolvedValue({ rows: [] });
      mockLoadIfPublished.mockRejectedValueOnce(new QuestionnaireLoadFailedError('v-1', 'Error'));
      const res = mockRes();
      await controller.savePrescreeningConfig(mockReq({ questions: validQuestions, faq: validFaq }, { id: 'v-1' }), res);
      expect(res.status).toHaveBeenCalledWith(502);
      const body = res.json.mock.calls[0][0];
      expect(body.code).toBe('QUESTIONNAIRE_LOAD_FAILED');
      expect(body.messages.es).toContain('no recibe postulaciones');
      expect(body.messages['pt-BR']).toContain('não recebe candidaturas');
      expect(mockClientQuery.mock.calls.map((c: unknown[]) => c[0])).toContain('COMMIT');
    });

    it('spec 120: publicar com a carga falhando → 502 com o mesmo código', async () => {
      mockPublish.mockRejectedValueOnce(new QuestionnaireLoadFailedError('v-1', 'Error'));
      mockQuery.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await controller.publishToTalentum(mockReq({}, { id: 'v-1' }), res);
      expect(res.status).toHaveBeenCalledWith(502);
      expect(res.json.mock.calls[0][0].code).toBe('QUESTIONNAIRE_LOAD_FAILED');
    });

    it('sets correct defaults for optional question fields', async () => {
      mockClientQuery.mockResolvedValue({ rows: [] });
      mockQuery.mockResolvedValue({ rows: [] });

      const req = mockReq(
        { questions: [{ question: 'Q', desiredResponse: 'R', weight: 5 }], faq: [] },
        { id: 'v-1' },
      );
      const res = mockRes();

      await controller.savePrescreeningConfig(req, res);

      // Find the INSERT call for questions
      const insertCall = mockClientQuery.mock.calls.find(
        (c: any) => typeof c[0] === 'string' && c[0].includes('INSERT INTO job_posting_prescreening_questions'),
      );
      expect(insertCall).toBeTruthy();
      const params = insertCall![1];
      expect(params[3]).toEqual(['text', 'audio']); // responseType default
      expect(params[6]).toBe(false);                 // required default
      expect(params[7]).toBe(true);                  // analyzed default
      expect(params[8]).toBe(false);                 // earlyStoppage default
    });

    it('rolls back transaction on error', async () => {
      mockClientQuery
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({}) // DELETE questions
        .mockRejectedValueOnce(new Error('relation does not exist'));

      const req = mockReq({ questions: validQuestions, faq: [] }, { id: 'v-1' });
      const res = mockRes();

      await controller.savePrescreeningConfig(req, res);

      const calls = mockClientQuery.mock.calls.map((c: any) => c[0]);
      expect(calls).toContain('ROLLBACK');
      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  // ── getPrescreeningConfig ────────────────────────────────────────

  describe('getPrescreeningConfig', () => {
    it('returns questions and faq with camelCase mapping', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [{
            id: 'q1', question: 'Q1', response_type: ['text'], desired_response: 'R1',
            weight: 8, required: false, analyzed: true, early_stoppage: false, question_order: 1,
          }],
        })
        .mockResolvedValueOnce({
          rows: [{ id: 'f1', question: 'FQ', answer: 'FA', faq_order: 1 }],
        });

      const req = mockReq({}, { id: 'v-1' });
      const res = mockRes();

      await controller.getPrescreeningConfig(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const data = res.json.mock.calls[0][0].data;
      expect(data.questions[0]).toEqual(expect.objectContaining({
        desiredResponse: 'R1',
        responseType: ['text'],
        earlyStoppage: false,
        questionOrder: 1,
      }));
      expect(data.faq[0]).toEqual(expect.objectContaining({
        question: 'FQ',
        answer: 'FA',
        faqOrder: 1,
      }));
    });
  });

  // ── publishToTalentum ────────────────────────────────────────────

  describe('publishToTalentum', () => {
    it('delegates to use case and returns result', async () => {
      mockPublish.mockResolvedValueOnce({ projectId: 'p1', publicId: 'pub1', whatsappUrl: 'https://wa.me/...' });
      const req = mockReq({}, { id: 'v-1' });
      const res = mockRes();

      await controller.publishToTalentum(req, res);

      // Onda B: controller now passes actor as 2nd arg — verify jobPostingId still correct
      expect(mockPublish).toHaveBeenCalledWith(
        { jobPostingId: 'v-1' },
        expect.objectContaining({ actorType: 'HUMAN', actorLabel: 'admin_panel' }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        success: true,
        data: expect.objectContaining({ whatsappUrl: 'https://wa.me/...' }),
      }));
    });
  });

  // ── unpublishFromTalentum ────────────────────────────────────────

  describe('unpublishFromTalentum', () => {
    it('delegates to the use case with the actor and returns 200', async () => {
      mockUnpublish.mockResolvedValueOnce(undefined);
      const res = mockRes();

      await controller.unpublishFromTalentum(mockReq({}, { id: 'v-1' }), res);

      expect(mockUnpublish).toHaveBeenCalledWith(
        { jobPostingId: 'v-1' },
        expect.objectContaining({ actorType: 'HUMAN', actorLabel: 'admin_panel' }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('maps PublishError to its status code', async () => {
      const { PublishError } = jest.requireMock('@modules/integration');
      mockUnpublish.mockRejectedValueOnce(new PublishError(409, 'not published'));
      const res = mockRes();

      await controller.unpublishFromTalentum(mockReq({}, { id: 'v-1' }), res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: 'not published' });
    });

    it('maps any other error to 500', async () => {
      mockUnpublish.mockRejectedValueOnce(new Error('boom'));
      const res = mockRes();

      await controller.unpublishFromTalentum(mockReq({}, { id: 'v-1' }), res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: 'Failed to unpublish from Talentum', details: 'boom' }));
    });
  });

  // ── D3 a/b: gancho de propagação ao Talentum ─────────────────────

  describe('propagação ao Talentum (D3 a/b)', () => {
    const questions = [{ question: 'Q', desiredResponse: 'R', weight: 5 }];

    it('(a) prescreening-config: propaga DEPOIS do COMMIT e devolve talentumSync aditivo', async () => {
      mockQuery.mockResolvedValue({ rows: [] });
      mockPropagate.mockResolvedValue({ status: 'OK' });
      const res = mockRes();

      await controller.savePrescreeningConfig(mockReq({ questions, faq: [] }, { id: 'v-1' }), res);

      expect(mockPropagate).toHaveBeenCalledTimes(1);
      expect(mockPropagate.mock.calls[0][0]).toBe('v-1');
      const commitOrder = mockClientQuery.mock.invocationCallOrder[mockClientQuery.mock.calls.findIndex((c: any) => c[0] === 'COMMIT')];
      expect(mockPropagate.mock.invocationCallOrder[0]).toBeGreaterThan(commitOrder);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, talentumSync: { status: 'OK' } }));
    });

    it('(a) vaga em rascunho (NOT_PUBLISHED): resposta sem talentumSync; falha do envio não derruba a gravação', async () => {
      mockQuery.mockResolvedValue({ rows: [] });
      const draftRes = mockRes();
      await controller.savePrescreeningConfig(mockReq({ questions, faq: [] }, { id: 'v-1' }), draftRes);
      expect(draftRes.json.mock.calls[0][0]).not.toHaveProperty('talentumSync');

      mockPropagate.mockResolvedValue({ status: 'OTHER_ACCOUNT', message: 'otra cuenta' });
      const res = mockRes();
      await controller.savePrescreeningConfig(mockReq({ questions, faq: [] }, { id: 'v-1' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ talentumSync: { status: 'OTHER_ACCOUNT', message: 'otra cuenta' } }));
    });

    it('(b) generate-talentum-description: gera (grava) e depois propaga', async () => {
      mockGenerateDescription.mockResolvedValueOnce({ description: 'D' });
      mockPropagate.mockResolvedValue({ status: 'FAILED', message: 'x' });
      const res = mockRes();

      await controller.generateTalentumDescription(mockReq({}, { id: 'v-1' }), res);

      expect(mockPropagate).toHaveBeenCalledTimes(1);
      expect(mockGenerateDescription.mock.invocationCallOrder[0]).toBeLessThan(mockPropagate.mock.invocationCallOrder[0]);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { description: 'D' }, talentumSync: { status: 'FAILED', message: 'x' } }));
    });
  });

  // ── generateTalentumDescription ──────────────────────────────────

  describe('generateTalentumDescription', () => {
    it('delegates to TalentumDescriptionService', async () => {
      mockGenerateDescription.mockResolvedValueOnce({ description: 'Generated text...' });
      const req = mockReq({}, { id: 'v-1' });
      const res = mockRes();

      await controller.generateTalentumDescription(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        data: { description: 'Generated text...' },
      }));
    });
  });

  // ── generateAIContent ────────────────────────────────────────────

  describe('generateAIContent', () => {
    const VACANCY_ROW = {
      id: 'v-1',
      title: 'CASO 100-1',
      case_number: 100,
      required_professions: ['AT'],
      required_sex: null,
      age_range_min: null,
      age_range_max: null,
      required_experience: null,
      worker_attributes: null,
      schedule: null,
      work_schedule: null,
      providers_needed: 1,
      salary_text: null,
      payment_day: null,
      daily_obs: null,
      address_formatted: null,
      city: null,
      state: null,
      diagnosis: null,
      dependency_level: null,
      service_type: null,
    };

    beforeEach(() => {
      mockGenerateDescriptionPreview.mockReset();
      mockGenerateFromVacancyData.mockReset();
    });

    it('returns 404 when vacancy not found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });
      const req = mockReq({}, { id: 'nonexistent' });
      const res = mockRes();

      await controller.generateAIContent(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: false, error: 'Vacancy not found' }),
      );
    });

    it('returns { description, prescreening: { questions, faq } } on success', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [VACANCY_ROW] });

      mockGenerateDescriptionPreview.mockResolvedValueOnce({
        title: 'CASO 100-1',
        description: 'Generated description text',
      });

      mockGenerateFromVacancyData.mockResolvedValueOnce({
        prescreening: {
          questions: [{ question: 'Q1?', desiredResponse: 'Yes', weight: 8 }],
          faq: [{ question: 'FAQ1?', answer: 'Ans' }],
        },
      });

      const req = mockReq({}, { id: 'v-1' });
      const res = mockRes();

      await controller.generateAIContent(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const body = res.json.mock.calls[0][0];
      expect(body.success).toBe(true);
      expect(body.data.description).toBe('Generated description text');
      expect(body.data.prescreening.questions).toHaveLength(1);
      expect(body.data.prescreening.faq).toHaveLength(1);
    });

    it('hands the EFFECTIVE schedule, providers and age range of the row to the parser (vaga-le-servico)', async () => {
      const schedule = [{ dayOfWeek: 3, startTime: '14:15', endTime: '18:45' }];
      mockQuery.mockResolvedValueOnce({
        rows: [{ ...VACANCY_ROW, schedule, providers_needed: 3, age_range_min: 20, age_range_max: 30 }],
      });
      mockGenerateDescriptionPreview.mockResolvedValueOnce({ title: 'T', description: 'D' });
      mockGenerateFromVacancyData.mockResolvedValueOnce({ prescreening: { questions: [], faq: [] } });

      await controller.generateAIContent(mockReq({}, { id: 'v-1' }), mockRes());

      const vacancyArg = mockGenerateFromVacancyData.mock.calls[0][0];
      expect(vacancyArg).toMatchObject({ schedule, providers_needed: 3, age_range_min: 20, age_range_max: 30 });
    });

    it('does NOT persist anything (no UPDATE query issued)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [VACANCY_ROW] });
      mockGenerateDescriptionPreview.mockResolvedValueOnce({ title: 'T', description: 'D' });
      mockGenerateFromVacancyData.mockResolvedValueOnce({
        prescreening: { questions: [], faq: [] },
      });

      const req = mockReq({}, { id: 'v-1' });
      const res = mockRes();

      await controller.generateAIContent(req, res);

      // Only 1 DB query (SELECT) — no UPDATE
      expect(mockQuery).toHaveBeenCalledTimes(1);
      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('SELECT');
      expect(sql).not.toContain('UPDATE');
    });

    it('passes workerType=CUIDADOR when professions include CUIDADOR', async () => {
      const cuidadorRow = { ...VACANCY_ROW, required_professions: ['CUIDADOR'] };
      mockQuery.mockResolvedValueOnce({ rows: [cuidadorRow] });
      mockGenerateDescriptionPreview.mockResolvedValueOnce({ title: 'T', description: 'D' });
      mockGenerateFromVacancyData.mockResolvedValueOnce({
        prescreening: { questions: [], faq: [] },
      });

      const req = mockReq({}, { id: 'v-1' });
      const res = mockRes();

      await controller.generateAIContent(req, res);

      expect(mockGenerateFromVacancyData).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Object),
        expect.any(Object),
        'CUIDADOR',
      );
    });

    it('returns 500 when AI service throws', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [VACANCY_ROW] });
      mockGenerateDescriptionPreview.mockRejectedValueOnce(new Error('GEMINI_API_KEY não configurado'));

      const req = mockReq({}, { id: 'v-1' });
      const res = mockRes();

      await controller.generateAIContent(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: 'Failed to generate AI content',
        }),
      );
    });
  });
});
