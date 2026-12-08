/**
 * TalentumDescriptionService — Unit Tests
 *
 * Coverage: constructor (GEMINI_API_KEY validation), generateDescription
 * (DB query, Gemini API call, Marco text, DB save), callGemini (prompt
 * assembly, HTTP error, empty response), and all edge cases.
 *
 * Mocks: DatabaseConnection (singleton + Pool), global.fetch (Gemini API),
 * AiPromptRepository (T018 — dublê do repositório, não bate no Pool mockado
 * acima: mantém as asserções de query count das SELECTs de vacante intactas).
 */

// ── Mocks ────────────────────────────────────────────────────────────

const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
const mockClientRelease = jest.fn();
const mockPool = {
  query: mockQuery,
  connect: jest.fn().mockResolvedValue({ query: mockClientQuery, release: mockClientRelease }),
};

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: () => ({
      getPool: () => mockPool,
    }),
  },
}));

// T018: o serviço agora lê o system prompt de `ai_prompts` via
// AiPromptRepository.findActiveBySlug (leitura de serviço — respeita `is_active`),
// não mais de uma constante no código (a antiga DESCRIPTION_SYSTEM_PROMPT foi apagada no corte T051).
// O dublê é a própria classe (jest.mock do módulo) — nunca bate no Pool acima.
const mockFindActiveBySlug = jest.fn();
jest.mock('../../../src/modules/integration/infrastructure/AiPromptRepository', () => ({
  AiPromptRepository: jest.fn().mockImplementation(() => ({
    findActiveBySlug: mockFindActiveBySlug,
  })),
}));

// Vertex AI auth via ADC — mock GoogleAuth so tests don't hit the metadata server.
jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getAccessToken: jest.fn().mockResolvedValue('test-access-token'),
    getProjectId: jest.fn().mockResolvedValue('test-project'),
  })),
}));

// Conteúdo seedado pela migration 487 (byte a byte) — usado só como o valor
// PADRÃO do dublê do repositório acima, para não reescrever as asserções de
// conteúdo já existentes. Não é mais usado pelo serviço (T018).
// Cópia local do texto seedado pela migration 487 (a constante saiu do código na T051a).
const DESCRIPTION_SYSTEM_PROMPT = `Sos un especialista en redacción de propuestas de prestación de servicios terapéuticos para EnLite Health Solutions.

Tu tarea: generar la descripción de una vacante para publicar en Talentum, en formato JSON con dos campos.

Reglas obligatorias:
1. Privacidad absoluta: NUNCA incluyas datos personales identificables del paciente (nombres, DNI, direcciones exactas). Usá descripciones generales.
2. Lenguaje profesional: NUNCA uses lenguaje laboral ("contratar", "equipo", "trabajo"). La relación es de "prestación de servicios" o "profesional independiente".
3. Flexibilidad de horarios: Si el caso tiene múltiples turnos posibles, presentá la propuesta aclarando que el profesional puede postularse para un solo turno o jornada completa.
4. Voseo argentino: usá "vos" en lugar de "tú". Tono cercano, amable, humano y profesional.
5. Terminología correcta: usar "Certificado de AT", "Certificación", "Formación en Acompañamiento Terapéutico". NUNCA "Título", "Matrícula", "Habilitante".
6. Texto plano sin markdown, sin asteriscos, sin encabezados. SIN saludos, introducciones ni despedidas.
7. NO incluyas el texto del "Marco de Acompañamiento" institucional — el sistema lo agrega automáticamente al final.
8. La "Zona" se entrega como una lista deduplicada (barrio, ciudad y/o provincia). NO infieras "capital" ni el centro de una provincia solo porque la zona menciona el nombre de la provincia. Usá literalmente el texto provisto.

Estructura del output:
- "propuesta": resumen objetivo del caso (tipo de profesional, zona, dispositivo, jornada, días/horarios disponibles, cantidad de prestadores, objetivo del acompañamiento basado en patologías y dependencia). 60-250 palabras.
- "perfilProfesional": perfil ideal (sexo si excluyente, formación requerida, experiencia, atributos valorados). 60-250 palabras.`;

const originalFetch = global.fetch;
const mockFetch = jest.fn();

beforeAll(() => {
  global.fetch = mockFetch as unknown as typeof fetch;
});

afterAll(() => {
  global.fetch = originalFetch;
});

beforeEach(() => {
  mockFetch.mockReset();
  mockQuery.mockReset();
  mockClientQuery.mockReset();
  mockClientRelease.mockReset();
  // Default: client queries (BEGIN, UPDATE talentum_description, audit SAVEPOINT, COMMIT) resolve safely.
  mockClientQuery.mockResolvedValue({ rows: [] });
  mockPool.connect.mockResolvedValue({ query: mockClientQuery, release: mockClientRelease });

  // Default: ai_prompts tem a linha VACANCY_DESCRIPTION com o MESMO conteúdo que a
  // constante antiga (migration 487 semeia byte a byte) — mantém as asserções
  // pré-existentes de conteúdo do systemInstruction válidas sem tocar nelas.
  mockFindActiveBySlug.mockReset();
  mockFindActiveBySlug.mockResolvedValue({
    slug: 'VACANCY_DESCRIPTION',
    body: DESCRIPTION_SYSTEM_PROMPT,
    version: 1,
    isActive: true,
    createdBy: 'migration-487-seed',
    updatedBy: 'migration-487-seed',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
});

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Mocks a Gemini response. The service expects JSON-shaped output
 * (`{ propuesta, perfilProfesional }`). When the test passes a plain string
 * we use it as `propuesta` and fall back for `perfilProfesional` so the
 * service's JSON parsing always succeeds.
 *
 * Pass `{ rawText: '...' }` to bypass JSON wrapping (useful to test the
 * "Gemini returned non-JSON" error path).
 */
function mockGeminiResponse(
  payload:
    | { propuesta?: string; perfilProfesional?: string }
    | { rawText: string }
    | string,
) {
  let text: string;
  if (typeof payload === 'string') {
    text = JSON.stringify({
      propuesta: payload,
      perfilProfesional: 'Perfil sugerido por defecto.',
    });
  } else if ('rawText' in payload) {
    text = payload.rawText;
  } else {
    text = JSON.stringify({
      propuesta: payload.propuesta ?? 'Resumen objetivo del caso.',
      perfilProfesional: payload.perfilProfesional ?? 'Perfil sugerido.',
    });
  }
  const body = {
    candidates: [{ content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 },
  };
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

function mockGeminiError(status: number, body: string) {
  return {
    ok: false,
    status,
    text: async () => body,
    json: async () => ({}),
  };
}

function makeVacancyRow(overrides: Record<string, any> = {}) {
  return {
    case_number: 747,
    title: 'Caso 747',
    worker_profile_sought: 'AT con experiencia en adultos mayores',
    required_professions: ['Psicóloga', 'AT'],
    required_sex: 'Femenino',
    required_experience: null,
    schedule: null,
    city: 'Palermo',
    state: 'CABA',
    pathology_types: null,
    dependency_level: 'MODERADA',
    service_device_types: null,
    ...overrides,
  };
}

const MARCO_EXPECTED = 'El Marco de Acompañamiento:\nEnLite Health Solutions ofrece a los prestadores un marco de trabajo';

// ── Tests ────────────────────────────────────────────────────────────

describe('TalentumDescriptionService', () => {
  const origKey = process.env.GEMINI_API_KEY;
  const origModel = process.env.GEMINI_MODEL;

  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    delete process.env.GEMINI_MODEL;
  });

  afterEach(() => {
    if (origKey !== undefined) process.env.GEMINI_API_KEY = origKey;
    else delete process.env.GEMINI_API_KEY;
    if (origModel !== undefined) process.env.GEMINI_MODEL = origModel;
    else delete process.env.GEMINI_MODEL;
  });

  // Need fresh import after mocks
  function createService() {
    // Re-require to pick up env var changes
    const { TalentumDescriptionService } = require('../../../src/modules/integration/infrastructure/TalentumDescriptionService');
    return new TalentumDescriptionService();
  }

  // ── Constructor ──────────────────────────────────────────────────
  describe('constructor', () => {
    it('initializes without requiring an API key (Vertex via ADC)', () => {
      delete process.env.GEMINI_API_KEY;
      const service = createService();
      expect(service).toBeDefined();
    });

    it('uses default model when GEMINI_MODEL not set', () => {
      delete process.env.GEMINI_MODEL;
      const service = createService();
      expect(service).toBeDefined();
      // Internal model defaults to 'gemini-2.5-pro' — verified via URL check
    });

    it('uses custom GEMINI_MODEL when set', () => {
      process.env.GEMINI_MODEL = 'gemini-custom';
      const service = createService();
      expect(service).toBeDefined();
    });
  });

  // ── generateDescription ──────────────────────────────────────────
  describe('generateDescription()', () => {
    it('happy path: fetches vacancy, calls Gemini, appends Marco, saves to DB, returns result', async () => {
      const vacancyRow = makeVacancyRow();
      // UPDATE now runs on clientQuery (Onda B transaction). Pool only used for SELECT.
      mockQuery.mockResolvedValueOnce({ rows: [vacancyRow] }); // SELECT vacancy

      const llmOutput = 'Descripción de la Propuesta:\nSe busca...\n\nPerfil Profesional Sugerido:\nMujer...';
      mockFetch.mockResolvedValueOnce(mockGeminiResponse(llmOutput));

      const service = createService();
      const result = await service.generateDescription('job-123');

      expect(result.title).toBe('Caso 747');
      expect(result.description).toContain('Descripción de la Propuesta:');
      expect(result.description).toContain('Perfil Profesional Sugerido:');
      expect(result.description).toContain(MARCO_EXPECTED);
    });

    it('always appends Marco text as section 3 (CA-3.2)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] }); // SELECT only
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('Section 1\n\nSection 2'));

      const service = createService();
      const result = await service.generateDescription('job-1');

      // Marco text is the last section
      const parts = result.description.split('\n\n');
      const lastSection = parts[parts.length - 1];
      expect(lastSection).toContain('El Marco de Acompañamiento:');
      expect(lastSection).toContain('bienestar del paciente.');
    });

    it('saves description to job_postings.talentum_description (CA-3.6)', async () => {
      // The UPDATE now runs inside a client transaction (Onda B audit-log).
      // pool.query is only used for the SELECT (loadInput); UPDATE is on clientQuery.
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] }); // SELECT vacancy
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('Generated text'));
      // clientQuery default (BEGIN, UPDATE, COMMIT) resolves via beforeEach.

      const service = createService();
      await service.generateDescription('job-save');

      // Pool: only 1 query (SELECT)
      expect(mockQuery).toHaveBeenCalledTimes(1);

      // UPDATE is on the transactional client
      const updateCall = mockClientQuery.mock.calls.find(
        (c: unknown[]) => typeof c[0] === 'string' && (c[0] as string).includes('UPDATE job_postings SET talentum_description'),
      );
      expect(updateCall).toBeDefined();
      expect((updateCall![1] as unknown[])[0]).toContain('Generated text');
      expect((updateCall![1] as unknown[])[0]).toContain('El Marco de Acompañamiento:');
      expect((updateCall![1] as unknown[])[1]).toBe('job-save');
    });

    it('throws when job posting not found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const service = createService();
      await expect(service.generateDescription('missing-id'))
        .rejects.toThrow('Job posting missing-id not found');
    });

    it('handles vacancy without patient data (LEFT JOIN nulls)', async () => {
      const rowNoPatient = makeVacancyRow({
        required_professions: null,
        required_sex: null,
        city: null,
        state: null,
        dependency_level: null,
      });

      mockQuery.mockResolvedValueOnce({ rows: [rowNoPatient] }); // SELECT only
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('No patient data description'));

      const service = createService();
      const result = await service.generateDescription('job-no-patient');

      expect(result.description).toBeTruthy();
      // Verify prompt includes 'No especificado' for missing fields
      const call = mockFetch.mock.calls[0];
      const body = JSON.parse(call[1].body);
      const userContent = body.contents[0].parts[0].text;
      expect(userContent).toContain('No especificado');
    });

    it('uses title fallback when title is null', async () => {
      const rowNoTitle = makeVacancyRow({ title: null, case_number: 999 });
      mockQuery.mockResolvedValueOnce({ rows: [rowNoTitle] }); // SELECT only
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('Description'));

      const service = createService();
      const result = await service.generateDescription('job-no-title');

      expect(result.title).toBe('Caso 999');
    });

    it('handles profession as array (joins with comma)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ required_professions: ['AT', 'Enfermera'] })] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-prof');

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      const userContent = body.contents[0].parts[0].text;
      expect(userContent).toContain('AT, Enfermera');
    });

    it('handles profession as non-array (shows No especificado)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ required_professions: null })] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-no-prof');

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      const userContent = body.contents[0].parts[0].text;
      expect(userContent).toContain('Tipo de Profesional: No especificado');
    });
  });

  // ── callGemini ────────────────────────────────────────────────────
  describe('callGemini (Gemini API interaction)', () => {
    it('sends correct generationConfig (CA-3.5)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-model');

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('gemini-2.5-pro');
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.generationConfig.temperature).toBe(0.3);
      // 4096 leaves enough budget for 2.5-pro thinking + ~500 tokens of JSON
      expect(body.generationConfig.maxOutputTokens).toBe(4096);
      expect(body.generationConfig.responseMimeType).toBe('application/json');
      // Schema forces structured output with the two fields we control
      expect(body.generationConfig.responseSchema.required).toEqual([
        'propuesta',
        'perfilProfesional',
      ]);
    });

    it('sends custom model from GEMINI_MODEL env', async () => {
      process.env.GEMINI_MODEL = 'gemini-custom-model';
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-custom-model');

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('gemini-custom-model');
    });

    it('calls the Vertex endpoint with an ADC bearer token (no API key in URL)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-auth');

      const url = mockFetch.mock.calls[0][0] as string;
      const init = mockFetch.mock.calls[0][1];
      expect(url).toContain('aiplatform.googleapis.com');
      expect(url).not.toContain('key=');
      expect(init.headers.Authorization).toBe('Bearer test-access-token');
    });

    it('sends inline system prompt with description-relevant rules', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-prompt');

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      const sysText = body.systemInstruction.parts[0].text as string;
      // Inline prompt must include the rules we extracted from the Drive doc
      expect(sysText).toContain('EnLite Health Solutions');
      expect(sysText).toContain('Voseo');
      expect(sysText).toContain('Privacidad');
      expect(sysText).toContain('"propuesta"');
      expect(sysText).toContain('"perfilProfesional"');
    });

    it('reads the system prompt from ai_prompts (VACANCY_DESCRIPTION) and uses the CURRENT row content, not the old constant (T018)', async () => {
      const customBody = 'PROMPT EDITADO PELA TELA — CONTEUDO NOVO, DIFERENTE DA CONSTANTE ANTIGA.';
      mockFindActiveBySlug.mockResolvedValueOnce({
        slug: 'VACANCY_DESCRIPTION',
        body: customBody,
        version: 7,
        isActive: true,
        createdBy: 'migration-487-seed',
        updatedBy: 'user-abc',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-09-29T00:00:00.000Z',
      });
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-prompt-from-table');

      expect(mockFindActiveBySlug).toHaveBeenCalledWith('VACANCY_DESCRIPTION');

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      const sysText = body.systemInstruction.parts[0].text as string;

      // A afirmação central: o texto que chegou ao MODELO é o da linha da
      // tabela (não apenas "o repositório foi chamado").
      expect(sysText).toBe(customBody);
      expect(sysText).not.toBe(DESCRIPTION_SYSTEM_PROMPT);
      expect(sysText).not.toContain('Sos un especialista en redacción');
    });

    it('throws when the VACANCY_DESCRIPTION row is missing, without falling back to the old constant (documents current behavior — T019a proves the full contract)', async () => {
      mockFindActiveBySlug.mockResolvedValueOnce(null);
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });

      const service = createService();
      await expect(service.generateDescription('job-prompt-missing'))
        .rejects.toThrow('AiPrompt not found: VACANCY_DESCRIPTION');

      // Nunca chega a chamar o Gemini com a constante antiga como fallback.
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('does not depend on any Drive fetch (prompt comes from ai_prompts)', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [makeVacancyRow({ required_professions: ['AT', 'CAREGIVER'] })],
      });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await expect(service.generateDescription('job-multi')).resolves.toBeDefined();
    });

    it('rejects refusal-string responses instead of saving them as description', async () => {
      // Defense-in-depth: if a future doc edit or code path leaks the
      // "Regla #7" refusal text into this service, throw a descriptive
      // error instead of silently publishing the refusal on Talentum.
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(
        mockGeminiResponse({
          propuesta: 'Se debe generar una vacante para cuidador en otro chat',
          perfilProfesional: 'Se debe generar una vacante para cuidador en otro chat',
        }),
      );

      const service = createService();
      await expect(service.generateDescription('job-refusal')).rejects.toThrow(
        /refusal instead of a description/,
      );
    });

    it('throws on Gemini HTTP error after exhausting retries', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      // 429 is transient — retried up to MAX_ATTEMPTS (5) before bubbling up.
      mockFetch.mockResolvedValue(mockGeminiError(429, 'Rate limit exceeded'));

      const service = createService();
      await expect(service.generateDescription('job-rate-limit'))
        .rejects.toThrow('Gemini API error 429');
      expect(mockFetch).toHaveBeenCalledTimes(5);
    });

    it('throws on empty Gemini response (no content)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: '' }] } }] }),
      });

      const service = createService();
      await expect(service.generateDescription('job-empty'))
        .rejects.toThrow('Empty response from Gemini API');
    });

    it('throws on empty candidates array', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ candidates: [] }),
      });

      const service = createService();
      await expect(service.generateDescription('job-no-choices'))
        .rejects.toThrow('Empty response from Gemini API');
    });

    it('trims propuesta/perfilProfesional from LLM JSON before assembling', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(
        mockGeminiResponse({
          propuesta: '  resumen del caso  \n\n',
          perfilProfesional: '\n\n  perfil sugerido  ',
        }),
      );

      const service = createService();
      const result = await service.generateDescription('job-trim');

      // Headers added by the service, no double-newline gaps from leftover ws
      expect(result.description).toMatch(/Descripción de la Propuesta:\nresumen del caso\n\nPerfil Profesional Sugerido:\nperfil sugerido\n\nEl Marco/);
    });

    it('includes zone from city + state combined', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ city: 'Palermo', state: 'CABA' })] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-zone');

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      const userContent = body.contents[0].parts[0].text;
      expect(userContent).toContain('Zona: Palermo, CABA');
    });

    it('handles zone with only city (no state)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ city: 'Belgrano', state: null })] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-city-only');

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.contents[0].parts[0].text).toContain('Zona: Belgrano');
    });

    it('handles zone with neither city nor state', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow({ city: null, state: null })] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-no-zone');

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.contents[0].parts[0].text).toContain('Zona: No especificado');
    });

    // PHI PR-A (T203): texto clínico nunca sai para o vendor. A sentinela é sintética.
    it('NÃO envia o diagnóstico ao Vertex: sentinela ausente do payload inteiro e da SQL', async () => {
      const SENTINELA = 'SENTINELA_CLINICA_XYZ';
      mockQuery.mockResolvedValueOnce({
        rows: [makeVacancyRow({ pathology_types: SENTINELA, diagnosis: SENTINELA })],
      });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescription('job-pathology');

      // fronteira de saída: dublê do fetch (Vertex) recebeu o payload inteiro (systemInstruction + user prompt)
      expect(mockFetch.mock.calls[0][1].body).not.toContain(SENTINELA);
      expect(mockFetch.mock.calls[0][1].body).not.toContain('Patolog');
      // e a leitura nem traz a coluna clínica
      expect(mockQuery.mock.calls[0][0]).not.toMatch(/p\.diagnosis/);
    });

    it('prompt carries the EFFECTIVE schedule, providers and age range of the row (vaga-le-servico)', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [makeVacancyRow({
          schedule: [{ dayOfWeek: 3, startTime: '14:15', endTime: '18:45' }],
          providers_needed: 3,
          age_range_min: 20,
          age_range_max: 30,
        })],
      });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse('text'));

      const service = createService();
      await service.generateDescriptionPreview('job-effective');

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      const prompt: string = body.contents[0].parts[0].text;
      expect(prompt).toContain('- Horarios: Mié: 14:15-18:45');
      expect(prompt).toContain('- Cantidad de prestadores: 3');
      expect(prompt).toContain('- Rango etario del prestador: De 20 a 30 años');
    });
  });

  // ── Regra dura: texto clínico nunca em log ───────────────────────
  describe('logs never carry LLM content (clinical text)', () => {
    const MARCADOR = 'DIAG_MARCADOR_XYZ';
    let logSpy: jest.SpyInstance;
    let errSpy: jest.SpyInstance;

    beforeEach(() => {
      logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
      logSpy.mockRestore();
      errSpy.mockRestore();
    });

    function allLogged(): string {
      return [...logSpy.mock.calls, ...errSpy.mock.calls]
        .map((args) => args.map((a: unknown) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
        .join('\n');
    }

    it('success path: does not log the generated content', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(
        mockGeminiResponse({ propuesta: `Caso con ${MARCADOR}`, perfilProfesional: 'Perfil.' }),
      );
      await createService().generateDescription('job-log-ok');
      expect(logSpy.mock.calls.length).toBeGreaterThan(0);
      expect(allLogged()).not.toContain(MARCADOR);
    });

    it('parse-failure path: does not log the unparseable content', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [makeVacancyRow()] });
      mockFetch.mockResolvedValueOnce(mockGeminiResponse({ rawText: `no es json ${MARCADOR}` }));
      await expect(createService().generateDescription('job-log-bad'))
        .rejects.toThrow('non-JSON');
      expect(errSpy.mock.calls.length).toBeGreaterThan(0);
      expect(allLogged()).not.toContain(MARCADOR);
    });
  });
});
