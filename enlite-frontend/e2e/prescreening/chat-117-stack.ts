/**
 * chat-117-stack.ts — peças comuns do e2e da tela do chat (spec 117). Mesma stack real da 114 (front, BFF, monolito, servico,
 * 2 Postgres, emulador do Firebase); zero `page.route`; modelo = stub (nenhuma chamada paga). Texto TODO inventado.
 * Digita como gente: click no campo + keyboard.type + Enter (nunca fill()).
 */
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { expect, type Locator, type Page } from '@playwright/test';
import {
  insertAptoWorker, insertEligibilityWorker, insertMinimalVacancy, cleanupEligibilityWorker, cleanupMinimalVacancy,
  type InsertEligibilityWorkerResult,
} from '../helpers/eligibility-worker-helper';
import { seedQuestionnaire, cleanupService, monolithSql } from '../helpers/prescreening-stack-helper';
import { loginAsEmulatorWorker } from '../helpers/prescreening-worker-login';

export type Lang = 'es' | 'pt-BR';
export const QUESTIONS = [
  { text: '¿Tenés experiencia acompañando a adultos mayores?', expected: 'Tiene experiencia previa acompañando a adultos mayores' },
  { text: '¿Podés trabajar los fines de semana?', expected: 'Puede trabajar sábados y domingos' },
  { text: '¿Tenés movilidad propia para llegar al domicilio?', expected: 'Cuenta con movilidad propia' },
];
export const ANSWERS = ['Sí, tengo tres años de experiencia', 'Sí, puedo los fines de semana', 'Sí, tengo movilidad propia'];
/** Mensagem que o motor falso reconhece como desvio (nao vira resposta). */
export const OFF_TOPIC: Record<Lang, string> = { es: 'Cuanto pagan?', 'pt-BR': 'Quanto vocês pagam?' };
export const CLOSING: Record<Lang, string> = { es: '¡Recibimos tus respuestas!', 'pt-BR': 'Recebemos suas respostas!' };
const PASSWORD = 'TestWorker123!';
/** Opcoes comuns dos prints: tolerancia da 114 e o CSS que esconde o aviso do emulador. */
export const SHOT = { maxDiffPixelRatio: 0.02, stylePath: join(dirname(fileURLToPath(import.meta.url)), 'chat-117-print.css') };

const workers: string[] = [];
const vacancies: string[] = [];

export const cleanupAll = (): void => {
  cleanupService(workers, vacancies);
  vacancies.forEach((v) => cleanupMinimalVacancy(v));
  workers.forEach((w) => cleanupEligibilityWorker(w));
};

async function newNamedWorker(): Promise<InsertEligibilityWorkerResult> {
  const w = insertAptoWorker();
  workers.push(w.workerId);
  const res = await fetch(`${process.env.E2E_FIREBASE_EMULATOR || 'http://127.0.0.1:9391'}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=any`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: w.email, password: PASSWORD, displayName: 'Marisol Gomez', returnSecureToken: true }),
  });
  expect(res.ok).toBe(true);
  return w;
}

/** Descricao publica INVENTADA, longa e em varias linhas: passa de 3 linhas em 1280 px e mais ainda em 360 px. */
export const DESCRIPTION_LINES = [
  'Descripcion inventada para la prueba: acompanamiento en un domicilio ficticio, con visitas de lunes a viernes.',
  'Segunda linea inventada: se coordina con una familia imaginaria y se registra cada visita en un cuaderno de ejemplo.',
  'Tercera linea inventada: materiales de ejemplo, horarios de ejemplo y reuniones de ejemplo cada semana.',
  'Cuarta linea inventada: esta ultima frase existe solo para que el texto largo crezca al expandir.',
];

/** Caso fixo (EN1411): o codigo do cabecalho do chat entra nos prints e nao pode mudar a cada rodada. */
const FIXED_CASE_NUMBER = 1411;
const FIXED_VACANCY_BASE = 7030;

/**
 * `vacancy_number` e UNIQUE (idx_job_postings_vacancy_number) e varias vagas vivem juntas ate o afterAll: um numero FIXO POR VAGA.
 * Parte de um hash estavel do titulo (cada teste tem o seu) e sobe ate achar um numero livre no banco efemero do CI; sem sobra
 * de rodada anterior o numero e o mesmo em toda rodada. Roda so na pilha prescreening (docker exec no Postgres do monolito).
 */
function fixedVacancyNumber(title: string): number {
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) % 2000;
  for (let n = FIXED_VACANCY_BASE + h; ; n++) {
    if (monolithSql(`SELECT 1 FROM job_postings WHERE vacancy_number = ${n}`).length === 0) return n;
  }
}

function newVacancy(title: string, zone?: string, description?: string[], comQuestionario = true): string {
  const id = insertMinimalVacancy({ includeInPublicListing: true });
  monolithSql(`UPDATE job_postings SET title = '${title}', case_number = ${FIXED_CASE_NUMBER}, vacancy_number = ${fixedVacancyNumber(title)} WHERE id = '${id}'`);
  if (description) monolithSql(`UPDATE job_postings SET talentum_description = E'${description.join('\\n')}' WHERE id = '${id}'`);
  // Zona longa (so fixture): faz o texto da vaga passar da largura de uma linha em 360 px.
  if (zone) monolithSql(`UPDATE patient_addresses SET neighborhood = '${zone}' WHERE patient_id = (SELECT patient_id FROM job_postings WHERE id = '${id}')`);
  if (comQuestionario) seedQuestionnaire(id, QUESTIONS);
  vacancies.push(id);
  return id;
}

export const urlOf = (jobId: string) => `/vacantes/${jobId}/prescreening`;
export const composer = (page: Page) => page.getByTestId('chat-composer').getByRole('textbox');
export const bubbles = (page: Page) => page.getByTestId('chat-bubble');

/** Click no campo, keyboard.type, ENTER; espera o servico aceitar (campo limpo) e a Luz terminar de "escrever". */
export async function say(page: Page, text: string): Promise<void> {
  await composer(page).click();
  await page.keyboard.type(text);
  await expect(composer(page)).toHaveValue(text);
  await page.keyboard.press('Enter');
  await expect(composer(page)).toHaveValue('', { timeout: 30_000 });
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
}

export const NOTICE_ACCEPT = 'prescreening-notice-accept';

/** Aviso com aceite (T615): clica em "Entendi y acepto" e espera o servico aceitar (o botao sai da tela). */
export async function acceptNotice(page: Page): Promise<void> {
  const accept = page.getByTestId(NOTICE_ACCEPT);
  await expect(accept).toBeVisible({ timeout: 30_000 });
  await accept.click();
  await expect(accept).toHaveCount(0, { timeout: 30_000 });
}

/** Prestadora nova, vaga nova (com descricao se pedida), login pela tela, parada NO AVISO (sem aceitar). */
export async function openNotice(page: Page, lang: Lang, title: string, size = { width: 1280, height: 800 }, zone?: string, description?: string[]) {
  await page.setViewportSize(size);
  const w = await newNamedWorker();
  const job = newVacancy(title, zone, description);
  await loginAsEmulatorWorker(page, w, { lang });
  await page.goto(urlOf(job));
  await expect(page.getByTestId(NOTICE_ACCEPT)).toBeVisible({ timeout: 30_000 });
  return { w, job };
}

/**
 * Spec 118: prestadora nova + vaga nova, login pela tela, parada na PAGINA PUBLICA da vaga (/vacantes/:id).
 * `semQuestionario`: a vaga existe e tem o recibo da carga, mas o servico nao recebeu questionario (o 409 VACANCY_CLOSED).
 * `cadastroIncompleto`: a prestadora vem sem o nome (o monolito a recusa como nao elegivel).
 */
export async function openVacancyPage(page: Page, lang: Lang, title: string, opts: { semQuestionario?: boolean; cadastroIncompleto?: boolean } = {}) {
  await page.setViewportSize({ width: 1280, height: 800 });
  const w = opts.cadastroIncompleto ? insertEligibilityWorker({ firstName: false }) : await newNamedWorker();
  if (opts.cadastroIncompleto) workers.push(w.workerId);
  const job = newVacancy(title, undefined, undefined, !opts.semQuestionario);
  await loginAsEmulatorWorker(page, w, { lang });
  await page.goto(`/vacantes/${job}`);
  return { w, job };
}

/** Prestadora nova, vaga nova (com descricao se pedida), login pela tela, aceite do aviso, parada NA TELA DE ENTRADA. */
export async function openEntry(page: Page, lang: Lang, title: string, size = { width: 1280, height: 800 }, zone?: string, description?: string[]) {
  const opened = await openNotice(page, lang, title, size, zone, description);
  await acceptNotice(page);
  await expect(page.getByTestId('chat-entry-start')).toBeVisible({ timeout: 30_000 });
  return opened;
}

/** Prestadora nova, vaga nova, login pela tela, chat aberto na P1 (viewport escolhido DEPOIS do login). */
export async function openChat(page: Page, lang: Lang, title: string, size = { width: 1280, height: 800 }, zone?: string) {
  const { w, job } = await openEntry(page, lang, title, size, zone);
  await page.getByTestId('chat-entry-start').click();
  await expect(page.getByTestId('chat-progress')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
  return { w, job };
}

/** Elemento que rola: o ancestral do primeiro balao com overflow-y auto/scroll. */
export const scroller = (page: Page): Locator =>
  page.locator('xpath=//*[@data-testid="chat-bubble"][1]/ancestor::*[contains(@class,"overflow-y-auto")][1]');

export const scrollToEnd = (page: Page) => scroller(page).evaluate((el) => { el.scrollTop = el.scrollHeight; });
