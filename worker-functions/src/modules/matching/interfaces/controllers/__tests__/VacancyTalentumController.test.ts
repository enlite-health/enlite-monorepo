/**
 * VacancyTalentumController.test.ts
 *
 * Testa generateAIContent (503 amigavel no Gemini 429) e a recusa de vaga DE_BAJA no publish.
 * (spec 120 L6: syncFromTalentum, publishToTalentum e getTalentumStatus saíram.)
 */

// ── Mocks ────────────────────────────────────────────────────────

const mockQuery = jest.fn().mockResolvedValue({ rows: [] });
const mockGenerateDescriptionPreview = jest.fn();
const mockGenerateFromVacancyData = jest.fn();

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue({
        query: mockQuery,
        connect: jest.fn().mockResolvedValue({
          query: jest.fn().mockResolvedValue({ rows: [] }),
          release: jest.fn(),
        }),
      }),
    }),
  },
}));

// Mirrors the real GeminiApiError shape (status + isTransient getter) so the
// controller's `instanceof` + transient-mapping branch is exercised faithfully.
class MockGeminiApiError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`Gemini API error ${status}: ${body}`);
    this.name = 'GeminiApiError';
  }
  get isTransient(): boolean {
    return this.status === 429 || (this.status >= 500 && this.status <= 599);
  }
}

const mockPublish = jest.fn();
jest.mock('@modules/integration/application/PublishVacancyUseCase', () => ({
  PublishVacancyUseCase: jest.fn().mockImplementation(() => ({ publish: mockPublish })),
  PublishError: class PublishError extends Error {
    statusCode: number;
    constructor(message: string, statusCode: number) {
      super(message);
      this.statusCode = statusCode;
    }
  },
}));

jest.mock('@modules/integration', () => ({
  TalentumDescriptionService: jest.fn().mockImplementation(() => ({
    generateDescription: jest.fn(),
    generateDescriptionPreview: mockGenerateDescriptionPreview,
  })),
  GeminiVacancyParserService: jest.fn().mockImplementation(() => ({
    generateFromVacancyData: mockGenerateFromVacancyData,
  })),
  GeminiApiError: MockGeminiApiError,
}));

// ── Imports ──────────────────────────────────────────────────────

import { Request, Response } from 'express';
import { VacancyTalentumController } from '../VacancyTalentumController';
import { TalentumDescriptionService, GeminiVacancyParserService } from '@modules/integration';

// ── Helpers ──────────────────────────────────────────────────────

// Porta do Vertex: stub injetado no lugar da fábrica real (0 chamada ao Gemini).
const makeAiServices = jest.fn(() => ({
  descService: { generateDescriptionPreview: mockGenerateDescriptionPreview },
  parserService: { generateFromVacancyData: mockGenerateFromVacancyData },
})) as never;

// Spec 118: o loader é obrigatório no controller; aqui não é o assunto, então um que não faz nada.
const noopLoader = { loadIfPublished: async () => undefined };

function makeMockReq(): Partial<Request> {
  return {
    params: {},
    body: {},
    headers: {},
    query: {},
  };
}

function makeMockRes(): { res: Partial<Response>; getStatus: () => number | null; getBody: () => any } {
  let statusCode: number | null = null;
  let body: any = null;

  const res: Partial<Response> = {
    status: jest.fn().mockImplementation((code: number) => {
      statusCode = code;
      return res;
    }),
    json: jest.fn().mockImplementation((data: any) => {
      body = data;
      return res;
    }),
  };

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

// ── Tests ────────────────────────────────────────────────────────

// 503 retryable com mensagem amigável, sem `details`.
describe('VacancyTalentumController — generateAIContent', () => {
  let controller: VacancyTalentumController;

  const vacancyRow = {
    rows: [{
      id: 'vac-1', title: 'CASO 701-1546', case_number: 701,
      required_professions: ['AT'], required_sex: null,
      age_range_min: null, age_range_max: null, required_experience: null,
      worker_attributes: null, schedule: null, work_schedule: null,
      providers_needed: 1, salary_text: null, payment_day: null, daily_obs: null,
      address_formatted: null, city: null, state: null,
      diagnosis: null, dependency_level: null, service_type: null,
    }],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation();
    mockQuery.mockResolvedValue({ rows: [] });
    controller = new VacancyTalentumController(makeAiServices, noopLoader);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('deve retornar 503 amigável (sem details) quando Gemini 429 (DSQ)', async () => {
    mockQuery.mockResolvedValueOnce(vacancyRow);
    mockGenerateDescriptionPreview.mockRejectedValue(
      new MockGeminiApiError(429, '{ "error": { "status": "RESOURCE_EXHAUSTED" } }'),
    );
    mockGenerateFromVacancyData.mockResolvedValue({
      prescreening: { questions: [], faq: [] },
    });

    const req = { ...makeMockReq(), params: { id: 'vac-1' } };
    const { res, getStatus, getBody } = makeMockRes();

    await controller.generateAIContent(req as Request, res as Response);

    expect(getStatus()).toBe(503);
    expect(getBody().success).toBe(false);
    expect(getBody().error).toContain('sobrecargado');
    // Crítico: NÃO vaza o JSON cru da API.
    expect(getBody().details).toBeUndefined();
    expect(getBody().error).not.toContain('RESOURCE_EXHAUSTED');
  });

  it('T287 #313: usa a fabrica injetada (porta do Vertex); 0 instancia real dos servicos de IA', async () => {
    mockQuery.mockResolvedValueOnce(vacancyRow);
    mockGenerateDescriptionPreview.mockResolvedValue({ description: 'descricao-stub' });
    mockGenerateFromVacancyData.mockResolvedValue({ prescreening: { questions: [], faq: [] } });

    const req = { ...makeMockReq(), params: { id: 'vac-1' } };
    const { res, getStatus, getBody } = makeMockRes();

    await controller.generateAIContent(req as Request, res as Response);

    expect(getStatus()).toBe(200);
    expect(getBody().data.description).toBe('descricao-stub');
    expect(makeAiServices).toHaveBeenCalledTimes(1);
    expect(mockGenerateDescriptionPreview).toHaveBeenCalledWith('vac-1');
    expect(mockGenerateFromVacancyData).toHaveBeenCalledTimes(1);
    expect(TalentumDescriptionService).not.toHaveBeenCalled();
    expect(GeminiVacancyParserService).not.toHaveBeenCalled();
  });

  it('deve manter 500 + details para erro não-transitório (não-Gemini)', async () => {
    mockQuery.mockResolvedValueOnce(vacancyRow);
    mockGenerateDescriptionPreview.mockRejectedValue(new Error('boom interno'));
    mockGenerateFromVacancyData.mockResolvedValue({
      prescreening: { questions: [], faq: [] },
    });

    const req = { ...makeMockReq(), params: { id: 'vac-1' } };
    const { res, getStatus, getBody } = makeMockRes();

    await controller.generateAIContent(req as Request, res as Response);

    expect(getStatus()).toBe(500);
    expect(getBody().error).toBe('Failed to generate AI content');
    expect(getBody().details).toBe('boom interno');
  });
});

describe('VacancyTalentumController — vaga DE_BAJA (spec 084 R2/P7)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('publish em vaga DE_BAJA → 409 com código e es/pt-BR; o use case nem roda', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'DE_BAJA' }] });
    const { res, getStatus, getBody } = makeMockRes();
    const req = makeMockReq();
    req.params = { id: 'jp-1' };

    await new VacancyTalentumController(makeAiServices, noopLoader).publish(req as Request, res as Response);

    expect(getStatus()).toBe(409);
    expect(getBody()).toMatchObject({
      code: 'VACANCY_DE_BAJA_TALENTUM_REFUSED',
      messages: { es: expect.any(String), 'pt-BR': expect.any(String) },
    });
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('controle: vaga SEARCHING publica normalmente (o 409 não é geral)', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'SEARCHING' }] });
    mockPublish.mockResolvedValueOnce({ ok: true });
    const { res, getStatus } = makeMockRes();
    const req = makeMockReq();
    req.params = { id: 'jp-1' };
    await new VacancyTalentumController(makeAiServices, noopLoader).publish(req as Request, res as Response);
    expect(getStatus()).toBe(200);
    expect(mockPublish).toHaveBeenCalled();
  });
});
