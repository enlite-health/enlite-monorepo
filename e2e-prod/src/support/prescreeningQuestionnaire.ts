/**
 * prescreeningQuestionnaire.ts — carrega o questionário de pré-seleção numa vaga is_test.
 *
 * Desde 14/12 a vaga só aceita candidatura (`POST /api/worker-applications/track-channel`) se
 * tiver questionário carregado (recibo em `prescreening_questionnaire_load`); sem ele o backend
 * responde 409 VACANCY_NOT_PUBLISHABLE. Todo spec que cria vaga e candidata um worker chama isto
 * entre o `createVacancy` e o `track-channel`.
 *
 * Perguntas sintéticas fixas, sem nenhum dado de pessoa. Não cria recurso rastreável (o
 * questionário morre com a vaga, que já está no ledger por `createVacancy`).
 */
import { expect, type APIRequestContext } from '@playwright/test';

export const TEST_QUESTIONS = [
  { question: '[E2E] ¿Tenés experiencia previa en el rol?', desiredResponse: 'Tiene experiencia previa', weight: 5 },
  { question: '[E2E] ¿Podés trabajar los fines de semana?', desiredResponse: 'Puede trabajar sábados y domingos', weight: 5 },
];

/** POST /api/admin/vacancies/:id/prescreening-config (ctx = contexto do ADMIN). Assere 200. */
export async function loadTestQuestionnaire(staffCtx: APIRequestContext, vacancyId: string): Promise<void> {
  const res = await staffCtx.post(`/api/admin/vacancies/${vacancyId}/prescreening-config`, {
    data: { questions: TEST_QUESTIONS, faq: [] },
  });
  expect(res.status(), 'Publicar: carregar o questionário de pré-seleção (200)').toBe(200);
}
