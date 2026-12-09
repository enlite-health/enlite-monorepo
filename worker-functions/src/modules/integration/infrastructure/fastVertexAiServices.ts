/**
 * fastVertexAiServices — montagem dos dois serviços que falam com o Vertex AI (Gemini) no modelo
 * "fast" da produção. É a ÚNICA fábrica real: o composition root (`index.ts`) a entrega aos
 * handlers (generate-ai-content e preview de prompt); o teste entrega um stub no lugar e prova
 * zero chamada real ao Vertex.
 */
import { TalentumDescriptionService } from './TalentumDescriptionService';
import { GeminiVacancyParserService } from './GeminiVacancyParserService';

export interface FastVertexAiServices {
  descService: TalentumDescriptionService;
  parserService: GeminiVacancyParserService;
}

export type FastVertexAiServicesFactory = () => FastVertexAiServices;

export const createFastVertexAiServices: FastVertexAiServicesFactory = () => {
  const fastModel = process.env.GEMINI_MODEL_FAST ?? 'gemini-2.5-flash';
  return {
    descService: new TalentumDescriptionService(fastModel),
    parserService: new GeminiVacancyParserService(fastModel),
  };
};
