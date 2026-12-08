/**
 * GeminiVacancyParserService
 *
 * Calls Google Gemini to parse free-text vacancy data into structured JSON.
 * Replaces the manual Gem workflow where recruiters would paste case data
 * into Google AI Studio and manually copy results.
 *
 * Input:  free text with case details + worker type (AT or CUIDADOR)
 * Output: structured JSON with vacancy fields, prescreening questions,
 *         FAQ, and Talentum description sections.
 *
 * Heavy helpers (Talentum description parsing, retry logic) live in
 * GeminiVacancyParserHelpers.ts to keep this file ≤ 400 lines.
 */

import {
  VACANCY_RESPONSE_SCHEMA,
  JSON_OUTPUT_INSTRUCTIONS,
} from './gemini-vacancy-constants';
import { AiPromptRepository } from './AiPromptRepository';
import type { AiPromptSlug } from '../domain/AiPromptSlug';
import { normalizePrescreeningResponseType } from '@shared/utils/normalizePrescreeningResponseType';
import {
  parseFromTalentumDescriptionHelper,
  detectMissingFields,
  retryMissingFields,
} from './GeminiVacancyParserHelpers';
import { generateContentVertex } from './vertex-gemini';
import { redactClinicalLines } from './clinicalRedactor';

// ─────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────

export interface ParsedVacancyResult {
  vacancy: {
    case_number: number | null;
    title: string;
    required_professions: string[];
    required_sex: string | null;
    age_range_min: number | null;
    age_range_max: number | null;
    required_experience: string | null;
    worker_attributes: string | null;
    schedule: Array<{ dayOfWeek: number; startTime: string; endTime: string }>;
    work_schedule: string | null;
    /** Transit field (model OUTPUT, not sent to the vendor): goes to the patient diagnosis column via createWithPatientUpdate. Not persisted in job_postings. */
    pathology_types?: string | null;
    /** Transit field: passed to patients.dependency_level via createWithPatientUpdate. Not persisted in job_postings. */
    dependency_level?: string | null;
    providers_needed: number;
    salary_text: string | null;
    payment_day: string | null;
    daily_obs: string | null;
    status: string;
  };
  prescreening: {
    questions: Array<{
      question: string;
      responseType: string[];
      desiredResponse: string;
      weight: number;
      required: boolean;
      analyzed: boolean;
      earlyStoppage: boolean;
    }>;
    faq: Array<{
      question: string;
      answer: string;
    }>;
  };
  description: {
    titulo_propuesta: string;
    descripcion_propuesta: string;
    perfil_profesional: string;
  };
}

export type WorkerType = 'AT' | 'CUIDADOR';

export class PdfParseUnavailableError extends Error {
  readonly statusCode = 422;
  readonly code = 'pdf_parse_unavailable';
  constructor() {
    super('pdf_parse_unavailable');
    this.name = 'PdfParseUnavailableError';
  }
}

// ─────────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────────

export class GeminiVacancyParserService {
  private model: string;
  private promptRepo: AiPromptRepository;

  constructor(modelOverride?: string) {
    this.model = modelOverride ?? process.env.GEMINI_MODEL ?? 'gemini-2.5-pro';
    this.promptRepo = new AiPromptRepository();
  }

  async parseFromText(
    text: string,
    workerType: WorkerType,
    promptBodyOverride?: string,
  ): Promise<ParsedVacancyResult> {
    console.log(
      `[GeminiParser] Parsing vacancy text, workerType=${workerType}, len=${text.length}`,
    );

    const userParts = [{ text: redactClinicalLines(text) }];
    return this.callGeminiAndParse(userParts, workerType, promptBodyOverride);
  }

  /** PHI PR-A (DF-15): PDF livre não tem redação determinística; recusa até o P-2. */
  async parseFromPdf(_pdfBase64: string, _workerType: WorkerType): Promise<ParsedVacancyResult> {
    throw new PdfParseUnavailableError();
  }

  /**
   * Generates prescreening questions + FAQ from structured vacancy data
   * without requiring a PDF or raw text. Builds a plain-text summary and
   * delegates to parseFromText.
   */
  async generateFromVacancyData(
    vacancy: {
      title?: string;
      case_number?: number | string | null;
      required_professions?: string[];
      required_sex?: string | null;
      age_range_min?: number | null;
      age_range_max?: number | null;
      required_experience?: string | null;
      worker_attributes?: string | null;
      schedule?: Array<{ dayOfWeek: number; startTime: string; endTime: string }> | null;
      work_schedule?: string | null;
      providers_needed?: number | null;
      salary_text?: string | null;
      payment_day?: string | null;
      daily_obs?: string | null;
    },
    patient: {
      dependency_level?: string | null;
      service_type?: string[] | null;
    },
    address: {
      address_formatted?: string | null;
      city?: string | null;
      state?: string | null;
    },
    workerType: WorkerType = 'AT',
    promptBodyOverride?: string,
  ): Promise<ParsedVacancyResult> {
    const days = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const scheduleText =
      vacancy.schedule && vacancy.schedule.length > 0
        ? vacancy.schedule
            .map((s) => `${days[s.dayOfWeek] ?? '?'}: ${s.startTime}-${s.endTime}`)
            .join(', ')
        : 'No especificado';

    const text = [
      `Título: ${vacancy.title ?? 'Sin título'}`,
      `Caso N°: ${vacancy.case_number ?? 'No especificado'}`,
      `Tipo de profesional: ${(vacancy.required_professions ?? []).join(', ') || 'No especificado'}`,
      `Sexo requerido: ${vacancy.required_sex || 'Indistinto'}`,
      `Rango etario del AT: ${vacancy.age_range_min ?? '?'} a ${vacancy.age_range_max ?? '?'} años`,
      `Experiencia requerida: ${vacancy.required_experience || 'No especificada'}`,
      `Atributos del AT: ${vacancy.worker_attributes || 'No especificados'}`,
      `Horarios: ${scheduleText}`,
      `Jornada: ${vacancy.work_schedule || 'No especificada'}`,
      `Prestadores necesarios: ${vacancy.providers_needed ?? 1}`,
      `Salario: ${vacancy.salary_text || 'A convenir'}`,
      `Día de pago: ${vacancy.payment_day || 'No especificado'}`,
      `Nivel de dependencia: ${patient.dependency_level || 'No especificado'}`,
      `Tipo de servicio: ${(patient.service_type ?? []).join(', ') || 'No especificado'}`,
      `Zona: ${[address.city, address.state].filter(Boolean).join(', ') || address.address_formatted || 'No especificada'}`,
      vacancy.daily_obs ? `Observaciones: ${vacancy.daily_obs}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return this.parseFromText(text, workerType, promptBodyOverride);
  }

  async parseFromTalentumDescription(
    description: string,
    title: string,
  ): Promise<ParsedVacancyResult['vacancy']> {
    return parseFromTalentumDescriptionHelper(this.model, redactClinicalLines(description), title);
  }

  private async callGeminiAndParse(
    userParts: Array<Record<string, any>>,
    workerType: WorkerType,
    promptBodyOverride?: string,
  ): Promise<ParsedVacancyResult> {
    const systemPrompt = await this.buildSystemPrompt(workerType, promptBodyOverride);

    const response = await generateContentVertex(
      this.model,
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: userParts }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 8192,
          responseMimeType: 'application/json',
          responseSchema: VACANCY_RESPONSE_SCHEMA,
        },
      },
      'GeminiParser',
    );

    const data = (await response.json()) as {
      candidates: Array<{
        content: { parts: Array<{ text: string }> };
      }>;
      usageMetadata?: {
        promptTokenCount: number;
        candidatesTokenCount: number;
      };
    };

    if (data.usageMetadata) {
      console.log(
        `[GeminiParser] Tokens: prompt=${data.usageMetadata.promptTokenCount} ` +
          `completion=${data.usageMetadata.candidatesTokenCount}`,
      );
    }

    const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!content) throw new Error('Empty response from Gemini API');

    let parsed = JSON.parse(content) as ParsedVacancyResult;

    // Ensure sane defaults
    parsed.vacancy.status = parsed.vacancy.status || 'SEARCHING';
    parsed.vacancy.providers_needed = parsed.vacancy.providers_needed || 1;
    parsed.vacancy.required_professions =
      parsed.vacancy.required_professions?.length > 0
        ? parsed.vacancy.required_professions
        : [workerType === 'AT' ? 'AT' : 'CAREGIVER'];

    // Ticket 86ajfm80t: a IA às vezes gera responseType=['text'] só (perguntas
    // sensíveis). Forçamos áudio já na origem (forceAudio) para a prévia nascer
    // com "escrito e por áudio" como default — a recrutadora pode restringir a
    // só-texto depois pela UI, e essa escolha é respeitada no save.
    for (const q of parsed.prescreening?.questions ?? []) {
      q.responseType = normalizePrescreeningResponseType(q.responseType, { forceAudio: true });
    }

    // Retry missing critical fields with a focused second call
    const originalText = userParts
      .filter((p) => 'text' in p)
      .map((p) => (p as { text: string }).text)
      .join('\n');
    if (originalText) {
      const missing = detectMissingFields(parsed.vacancy);
      if (missing.length > 0) {
        console.log(
          `[GeminiParser] Missing fields detected: ${missing.join(', ')}. Retrying...`,
        );
        parsed.vacancy = await retryMissingFields(
          this.model,
          parsed.vacancy,
          originalText,
          missing,
        );
      }
    }

    console.log(
      `[GeminiParser] OK: case=${parsed.vacancy.case_number}, ` +
        `questions=${parsed.prescreening.questions.length}, ` +
        `faq=${parsed.prescreening.faq.length}`,
    );

    return parsed;
  }

  private async buildSystemPrompt(
    workerType: WorkerType,
    promptBodyOverride?: string,
  ): Promise<string> {
    // Override (preview de prompt não salvo, spec 029 T030): usa o texto recebido e NÃO consulta a tabela.
    if (promptBodyOverride !== undefined) {
      return promptBodyOverride + '\n\n' + JSON_OUTPUT_INSTRUCTIONS;
    }
    const slug: AiPromptSlug =
      workerType === 'AT' ? 'PRESCREENING_AT' : 'PRESCREENING_CAREGIVER';

    // Leitura de SERVIÇO (respeita is_active), sem cache e sem fallback (FR-031).
    const prompt = await this.promptRepo.findActiveBySlug(slug);
    if (!prompt) {
      throw new Error(`AiPrompt not found: ${slug}`);
    }

    return prompt.body + '\n\n' + JSON_OUTPUT_INSTRUCTIONS;
  }
}
