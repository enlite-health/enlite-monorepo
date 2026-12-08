/**
 * PHI PR-A (T205 + T221): texto clínico nunca sai para o Vertex pelo parser de vaga.
 *
 * Sentinela SINTÉTICA (nenhum texto clínico real). A prova é na FRONTEIRA DE SAÍDA:
 * o dublê do `fetch` (que é o Vertex) recebe o payload inteiro e a sentinela não pode estar nele.
 * Nenhuma chamada real a Vertex/Talentum: `fetch` e `google-auth-library` são dublês.
 */

const mockFetch = jest.fn();
(global as any).fetch = mockFetch;

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getAccessToken: jest.fn().mockResolvedValue('test-access-token'),
    getProjectId: jest.fn().mockResolvedValue('test-project'),
  })),
}));

const mockFindActiveBySlug = jest.fn();
jest.mock('../AiPromptRepository', () => ({
  AiPromptRepository: jest.fn().mockImplementation(() => ({
    findActiveBySlug: (...args: unknown[]) => mockFindActiveBySlug(...args),
  })),
}));

import { GeminiVacancyParserService, PdfParseUnavailableError } from '../GeminiVacancyParserService';
import { redactClinicalLines } from '../clinicalRedactor';

const SENTINELA = 'SENTINELA_CLINICA_XYZ';

const OK_RESPONSE = {
  vacancy: {
    case_number: 1, title: 'CASO 1', required_professions: ['AT'], required_sex: 'M',
    age_range_min: null, age_range_max: null, required_experience: 'x', worker_attributes: null,
    schedule: [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }], work_schedule: 'part-time',
    pathology_types: null, dependency_level: null, providers_needed: 1, salary_text: 'A convenir',
    payment_day: null, daily_obs: null, status: 'SEARCHING',
  },
  prescreening: { questions: [], faq: [] },
  description: { titulo_propuesta: 't', descripcion_propuesta: 'd', perfil_profesional: 'p' },
};

function okFetch() {
  return {
    ok: true,
    json: () => Promise.resolve({ candidates: [{ content: { parts: [{ text: JSON.stringify(OK_RESPONSE) }] } }] }),
    text: () => Promise.resolve(''),
  };
}

function sentBody(): string {
  return mockFetch.mock.calls.map((c) => String(c[1].body)).join('\n');
}

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(okFetch());
  mockFindActiveBySlug.mockReset();
  mockFindActiveBySlug.mockResolvedValue({ slug: 'PRESCREENING_AT', body: 'PROMPT', version: 1, isActive: true });
});

describe('redactClinicalLines', () => {
  it('remove linhas rotuladas como clínicas e preserva as demais', () => {
    const out = redactClinicalLines(
      [`Zona: Palermo`, `Patologías: ${SENTINELA}`, `- Diagnóstico: ${SENTINELA}`, `CID-11: ${SENTINELA}`, `Salario: A convenir`].join('\n'),
    );
    expect(out).not.toContain(SENTINELA);
    expect(out).toBe('Zona: Palermo\nSalario: A convenir');
  });
});

describe('GeminiVacancyParserService — clínico fora do prompt', () => {
  it('generateFromVacancyData: diagnóstico do paciente não chega ao Vertex', async () => {
    const svc = new GeminiVacancyParserService();
    await svc.generateFromVacancyData(
      { title: 'CASO 1', case_number: 1 },
      { diagnosis: SENTINELA, dependency_level: 'Leve', service_type: ['Domiciliario'] } as any,
      { city: 'Palermo', state: 'CABA' },
    );
    expect(mockFetch).toHaveBeenCalled();
    expect(sentBody()).not.toContain(SENTINELA);
    expect(sentBody()).not.toContain('Patolog');
    expect(sentBody()).toContain('Nivel de dependencia: Leve'); // controle positivo: o resto segue indo
  });

  it('parseFromText: linha clínica do texto livre é redigida antes do Vertex', async () => {
    const svc = new GeminiVacancyParserService();
    await svc.parseFromText(`Zona: Palermo\nPatologías: ${SENTINELA}\nDiagnóstico: ${SENTINELA}`, 'AT');
    expect(sentBody()).not.toContain(SENTINELA);
    expect(sentBody()).toContain('Zona: Palermo');
  });

  it('parseFromTalentumDescription: linha clínica da descrição é redigida antes do Vertex', async () => {
    const svc = new GeminiVacancyParserService();
    await svc.parseFromTalentumDescription(`Zona: Palermo\nPatologías: ${SENTINELA}`, 'CASO 1');
    expect(sentBody()).not.toContain(SENTINELA);
    expect(sentBody()).toContain('Zona: Palermo');
  });

  it('parseFromPdf recusa com 422 pdf_parse_unavailable e não chama o Vertex', async () => {
    const svc = new GeminiVacancyParserService();
    const err = await svc.parseFromPdf('dGVzdA==', 'AT').catch((e) => e);
    expect(err).toBeInstanceOf(PdfParseUnavailableError);
    expect(err.statusCode).toBe(422);
    expect(err.code).toBe('pdf_parse_unavailable');
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
