/**
 * PHI PR-A (T203): o diagnóstico do paciente nunca entra no prompt da descrição da vaga (Talentum).
 *
 * Sentinela SINTÉTICA (nenhum texto clínico real). A prova é na FRONTEIRA DE SAÍDA: o dublê de
 * `generateContentVertex` recebe o payload inteiro (systemInstruction + prompt do usuário) e a
 * sentinela não pode estar nele. O dublê do banco só devolve `diagnosis` se o SELECT o pedir
 * (`p.diagnosis`) — assim reintroduzir a coluna na query É o que faz o teste ficar vermelho.
 * Nenhuma chamada real a Vertex/banco.
 */
const mockGenerateContentVertex = jest.fn();
jest.mock('../vertex-gemini', () => ({
  generateContentVertex: (...args: unknown[]) => mockGenerateContentVertex(...args),
}));
jest.mock('../AiPromptRepository', () => ({
  AiPromptRepository: jest.fn().mockImplementation(() => ({
    findActiveBySlug: jest.fn().mockResolvedValue({ slug: 'VACANCY_DESCRIPTION', body: 'PROMPT', version: 1, isActive: true }),
  })),
}));
jest.mock('../../../matching/infrastructure/JobPostingAuditRepository', () => ({
  JobPostingAuditRepository: jest.fn().mockImplementation(() => ({})),
}));
const mockQuery = jest.fn();
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: () => ({ getPool: () => ({ query: (...a: unknown[]) => mockQuery(...a) }) }) },
}));

import { TalentumDescriptionService } from '../TalentumDescriptionService';

const SENTINELA = 'X-SENTINELA-DIAG';
const BASE_ROW = {
  case_number: 4242, title: 'CASO 4242', required_professions: ['AT'], required_sex: null,
  required_experience: null, worker_attributes: null, age_range_min: null, age_range_max: null,
  providers_needed: 1, schedule: [], work_schedule: 'part-time', salary_text: null, payment_day: null,
  city: 'Palermo', state: 'CABA', neighborhood: null, dependency_level: 'Leve', service_device_types: 'Domiciliario',
};

beforeEach(() => {
  mockGenerateContentVertex.mockReset();
  mockGenerateContentVertex.mockResolvedValue({
    json: () => Promise.resolve({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ propuesta: 'texto a', perfilProfesional: 'texto b' }) }] }, finishReason: 'STOP' }],
    }),
  });
  mockQuery.mockReset();
  mockQuery.mockImplementation((sql: string) =>
    Promise.resolve({ rows: [{ ...BASE_ROW, ...(sql.includes('p.diagnosis') ? { diagnosis: SENTINELA } : {}) }] }),
  );
});

describe('TalentumDescriptionService — clínico fora do prompt', () => {
  it('o prompt montado para o Vertex não contém o diagnóstico do paciente', async () => {
    await new TalentumDescriptionService().composeDescription('jp-1');

    expect(mockGenerateContentVertex).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(mockGenerateContentVertex.mock.calls[0][1]);
    expect(sent).toContain('4242'); // não-vazio: o prompt foi de fato montado com os dados da vaga
    expect(sent).not.toContain(SENTINELA);
    // a linha `Patologías:` do prompt do usuário (T203); o responseSchema fica fora (outro arquivo, ver LISTA do PR)
    expect(JSON.stringify(mockGenerateContentVertex.mock.calls[0][1].contents)).not.toMatch(/Patolog/i);
  });

  it('o SELECT da vaga não pede a coluna de diagnóstico', async () => {
    await new TalentumDescriptionService().composeDescription('jp-1');

    const sql = String(mockQuery.mock.calls[0][0]);
    expect(sql).toContain('p.dependency_level'); // não-vazio: é o SELECT certo
    expect(sql).not.toContain('diagnosis');
  });
});
