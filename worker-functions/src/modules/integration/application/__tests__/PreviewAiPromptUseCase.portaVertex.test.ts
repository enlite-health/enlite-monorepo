/**
 * T287 (rota #24, POST /api/admin/ai-prompts/:slug/preview) — porta do Vertex AI (Gemini).
 * Os serviços de IA chegam de fora (composition root); o teste injeta stub e prova 0 chamada real:
 * as classes reais (TalentumDescriptionService / GeminiVacancyParserService) não são instanciadas
 * dentro do caso de uso e `generateContentVertex` não é chamada. Texto sintético, sem dado clínico.
 */
const mockGenerateContentVertex = jest.fn();
jest.mock('../../infrastructure/vertex-gemini', () => ({
  generateContentVertex: (...args: unknown[]) => mockGenerateContentVertex(...args),
}));
jest.mock('../../infrastructure/TalentumDescriptionService', () => ({
  ...jest.requireActual('../../infrastructure/TalentumDescriptionService'),
  TalentumDescriptionService: jest.fn(),
}));
jest.mock('../../infrastructure/GeminiVacancyParserService', () => ({
  ...jest.requireActual('../../infrastructure/GeminiVacancyParserService'),
  GeminiVacancyParserService: jest.fn(),
}));
jest.mock('@shared/logging', () => ({ reportError: jest.fn() }));

import type { Pool } from 'pg';
import { PreviewAiPromptUseCase } from '../PreviewAiPromptUseCase';
import { TalentumDescriptionService } from '../../infrastructure/TalentumDescriptionService';
import { GeminiVacancyParserService } from '../../infrastructure/GeminiVacancyParserService';

const JOB_ID = '33333333-3333-3333-3333-333333333333';
const CASE_ROW = {
  id: JOB_ID, title: 'Caso sintetico', case_number: 1, required_professions: ['AT'], required_sex: null,
  age_range_min: null, age_range_max: null, required_experience: null, worker_attributes: null,
  schedule: null, work_schedule: null, providers_needed: 1, salary_text: null, payment_day: null,
  daily_obs: null, address_formatted: null, city: 'CABA', state: 'BA',
  diagnosis: null, dependency_level: null, service_type: null,
};

describe('PreviewAiPromptUseCase — porta do Vertex (T287 #24)', () => {
  const composeDescription = jest.fn();
  const generateFromVacancyData = jest.fn();
  const db = { query: jest.fn().mockResolvedValue({ rows: [CASE_ROW], rowCount: 1 }), connect: jest.fn() } as unknown as Pool;
  const useCase = new PreviewAiPromptUseCase({
    db,
    descService: { composeDescription } as never,
    parserService: { generateFromVacancyData } as never,
  });

  beforeEach(() => {
    composeDescription.mockReset().mockResolvedValue({ description: 'descricao-stub' });
    generateFromVacancyData.mockReset().mockResolvedValue({ prescreening: { questions: [], faq: [] } });
    mockGenerateContentVertex.mockReset();
  });

  it('VACANCY_DESCRIPTION usa o descService injetado: 0 instancia real, 0 chamada ao Vertex', async () => {
    const out = await useCase.execute({ slug: 'VACANCY_DESCRIPTION', body: 'TEXTO SINTETICO', jobPostingId: JOB_ID });

    expect(out.generated).toBe('descricao-stub');
    expect(composeDescription).toHaveBeenCalledTimes(1);
    expect(composeDescription).toHaveBeenCalledWith(JOB_ID, 'TEXTO SINTETICO');
    expect(TalentumDescriptionService).not.toHaveBeenCalled();
    expect(mockGenerateContentVertex).not.toHaveBeenCalled();
  });

  it.each(['PRESCREENING_AT', 'PRESCREENING_CAREGIVER'] as const)(
    '%s usa o parserService injetado: 0 instancia real, 0 chamada ao Vertex',
    async (slug) => {
      await useCase.execute({ slug, body: 'TEXTO SINTETICO', jobPostingId: JOB_ID });

      expect(generateFromVacancyData).toHaveBeenCalledTimes(1);
      expect(GeminiVacancyParserService).not.toHaveBeenCalled();
      expect(mockGenerateContentVertex).not.toHaveBeenCalled();
    },
  );
});
