/**
 * Spec 118 (DF-8): o controller REPASSA o loader do questionário ao port do publish e ao sync. Sem isto, a fiação esquecida
 * (publish ou sync sem loader) passaria despercebida: os testes do port e do use case isolados continuam verdes.
 */
const mockBuildPort = jest.fn();

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: jest.fn().mockReturnValue({ getPool: jest.fn().mockReturnValue({ query: jest.fn().mockResolvedValue({ rows: [] }) }) }) },
}));
jest.mock('@modules/integration/application/PublishVacancyUseCase', () => ({
  PublishVacancyUseCase: jest.fn().mockImplementation(() => ({ publish: jest.fn().mockResolvedValue({ ok: true }) })),
  PublishError: class PublishError extends Error {},
}));
jest.mock('../vacancyPublishedPortAdapter', () => ({ buildVacancyPublishedPort: (...a: unknown[]) => mockBuildPort(...a) }));
jest.mock('@modules/integration', () => ({
  TalentumDescriptionService: jest.fn(),
  GeminiVacancyParserService: jest.fn(),
  GeminiApiError: class GeminiApiError extends Error {},
}));

import type { Request, Response } from 'express';
import { VacancyTalentumController } from '../VacancyTalentumController';

const res = (): Response => {
  const r = { status: jest.fn(), json: jest.fn() };
  r.status.mockReturnValue(r);
  return r as unknown as Response;
};

describe('VacancyTalentumController — repasse do loader do questionário (spec 118 DF-8)', () => {
  const loader = { loadIfPublished: jest.fn().mockResolvedValue(undefined) };
  const controller = new VacancyTalentumController((() => ({})) as never, loader);

  beforeEach(() => jest.clearAllMocks());

  it('publish monta o port do publish com o loader', async () => {
    await controller.publish({ params: { id: 'jp-1' }, headers: {}, body: {} } as unknown as Request, res());
    expect(mockBuildPort).toHaveBeenCalledTimes(1);
    expect(mockBuildPort.mock.calls[0][1]).toBe(loader);
  });
});
