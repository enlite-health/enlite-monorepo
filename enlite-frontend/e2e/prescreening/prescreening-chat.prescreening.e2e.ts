/**
 * prescreening-chat.prescreening.e2e.ts — jornada da prestadora EM CHAT (spec 114, Emenda 3, T057; CA-53, CA-54, CA-55).
 *
 * Mesmo stack REAL do `prescreening-prestadora…` (front 5174, BFF, monolito, prescreening-service, 2 Postgres, emulador do
 * Firebase). Zero `page.route`; login pela tela; mensagem digitada com click + keyboard.type. O modelo e o classificador
 * FALSO do `prescreening-vertex-stub.cjs` (intencao por texto exato inventado): nenhuma chamada real, nenhum WhatsApp.
 * Oraculo = o banco do servico e os logs (processo do servico, API e BFF), nao so a tela. Texto inventado; nenhum texto de
 * resposta ou de desvio e impresso.
 * Variaveis alem das do spec existente: `PRESCREENING_SVC_LOG` (log do processo do servico) e, opcional, `PRESCREENING_BFF_LOG`.
 * Roda SO local (o CI nao tem o servico): `--project=prescreening`.
 */
import { execSync } from 'child_process';
import { readFileSync } from 'fs';
import { test, expect, type Page } from '@playwright/test';
import {
  insertAptoWorker, insertMinimalVacancy, cleanupEligibilityWorker, cleanupMinimalVacancy,
  type InsertEligibilityWorkerResult,
} from '../helpers/eligibility-worker-helper';
import {
  seedQuestionnaire, sessionRows, answerRows, turnRows, countText, verdictOf, cleanupService, monolithSql,
} from '../helpers/prescreening-stack-helper';
import { loginAsEmulatorWorker } from '../helpers/prescreening-worker-login';

const QUESTIONS = [
  { text: '¿Tenés experiencia acompañando a adultos mayores?', expected: 'Tiene experiencia previa acompañando a adultos mayores' },
  { text: '¿Podés trabajar los fines de semana?', expected: 'Puede trabajar sábados y domingos' },
  { text: '¿Tenés movilidad propia para llegar al domicilio?', expected: 'Cuenta con movilidad propia' },
];
// Mensagens que o classificador falso reconhece (ver o stub): o desvio COMECA com a frase (o sentinela vai depois).
const OFF_TOPIC = 'Cuanto pagan?';
const NOT_UNDERSTOOD = 'No entendi';
const REPEAT = 'puedes repetir la primera pregunta?';
const CHANGE_PREVIOUS = 'quiero cambiar la respuesta de la primera';
const HINT = 'Cual la mejor respuesta?';
const FIRST_NAME = 'Marisol';
const PASSWORD = 'TestWorker123!';
const RAW_INTENT = /\b(ANSWER|OFF_TOPIC|NOT_UNDERSTOOD|REPEAT|CHANGE_PREVIOUS|HINT)\b/;
const ONLINE = /en l[ií]nea/i;
const OPEN_STATES = ['INITIATED', 'IN_PROGRESS'];

type Lang = 'es' | 'pt-BR';
/** Copy do catalogo (es.json / pt-BR.json) so no que o teste confere; a variacao e `turn.seq % 2` (DF-37). */
const COPY: Record<Lang, { title: string; about: string; start: string; greeting: string; offTopicV0: string; changeV1: string; savedV0: string; limitV1: string; closing: string; shown: RegExp }> = {
  es: {
    title: 'Preguntas de la vacante', about: 'Sobre el puesto', start: 'Comenzar', greeting: `¡Hola, ${FIRST_NAME}! Soy Luz`,
    offTopicV0: 'Eso lo ve el equipo de reclutamiento', changeV1: 'Listo, podés cambiarla', savedV0: 'Listo, guardé el cambio',
    limitV1: 'Para consultas sobre la vacante', closing: '¡Recibimos tus respuestas!', shown: /¡Hola|Soy Luz|Sigamos|Eso lo ve|podés/,
  },
  'pt-BR': {
    title: 'Pré-screening', about: 'Sobre a vaga', start: 'Começar', greeting: `Oi, ${FIRST_NAME}! Eu sou a Luz`,
    offTopicV0: 'Isso é com a equipe de recrutamento', changeV1: 'Pronto, você pode mudar', savedV0: 'Pronto, guardei a mudança',
    limitV1: 'Para consultas sobre a vaga', closing: 'Recebemos suas respostas!', shown: /¡Hola|Soy Luz|Sigamos|Eso lo ve|podés/,
  },
};

const workers: string[] = [];
const vacancies: string[] = [];

function newVacancy(title: string): string {
  const id = insertMinimalVacancy({ includeInPublicListing: true });
  monolithSql(`UPDATE job_postings SET title = '${title}' WHERE id = '${id}'`);
  seedQuestionnaire(id, QUESTIONS);
  vacancies.push(id);
  return id;
}

/** A conta do emulador nasce COM nome (o `signUp` do helper de login nao poe): a saudacao usa o primeiro nome do login. */
async function newNamedWorker(): Promise<InsertEligibilityWorkerResult> {
  const w = insertAptoWorker();
  workers.push(w.workerId);
  const res = await fetch(`${process.env.E2E_FIREBASE_EMULATOR || 'http://127.0.0.1:9391'}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=any`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: w.email, password: PASSWORD, displayName: `${FIRST_NAME} Gomez`, returnSecureToken: true }),
  });
  expect(res.ok).toBe(true);
  return w;
}

const urlOf = (jobId: string) => `/vacantes/${jobId}/prescreening`;
const progress = (page: Page) => page.getByTestId('chat-progress');
const composer = (page: Page) => page.getByTestId('chat-composer').getByRole('textbox');
const bubble = (page: Page, text: string) => page.getByTestId('chat-bubble').filter({ hasText: text });

/** Digita como pessoa (click + keyboard.type), envia e espera o servico aceitar (campo limpo) e a Luz terminar de "escrever". */
async function say(page: Page, text: string): Promise<void> {
  await composer(page).click();
  await page.keyboard.type(text);
  await expect(composer(page)).toHaveValue(text);
  await page.getByTestId('chat-send').click();
  await expect(composer(page)).toHaveValue('', { timeout: 30_000 });
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
}

async function openEntry(page: Page, jobId: string): Promise<void> {
  await page.goto(urlOf(jobId));
  await expect(page.getByTestId('chat-entry-start')).toBeVisible({ timeout: 30_000 });
}

async function startChat(page: Page): Promise<void> {
  await page.getByTestId('chat-entry-start').click();
  await expect(progress(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
}

async function sessionOf(workerId: string, jobId: string) {
  const s = sessionRows(workerId).filter((r) => r.jobPostingId === jobId);
  expect(s).toHaveLength(1);
  return s[0];
}

const bubbles = (page: Page) =>
  page.getByTestId('chat-bubble').evaluateAll((els) => els.map((e) => ({ kind: (e as HTMLElement).dataset.kind ?? '', text: e.textContent ?? '' })));

/** Texto visivel da pagina inteira (o que a prestadora le). */
const pageText = (page: Page) => page.locator('body').innerText();

/** Percurso completo: entrada -> saudacao -> P1 -> desvio -> troca -> P1 de novo -> P2 -> P3. Para antes de olhar o fecho. */
async function journey(page: Page, lang: Lang, beforeLast: (page: Page) => Promise<void> = async () => {}) {
  const c = COPY[lang];
  const w = await newNamedWorker();
  const job = newVacancy(`CASO E2E CHAT ${lang}`);
  await loginAsEmulatorWorker(page, w, { lang });
  await openEntry(page, job);
  await expect(page.getByTestId('chat-entry')).toContainText(c.title);
  await expect(page.getByTestId('chat-entry')).toContainText('5 min');
  await expect(page.getByTestId('chat-entry')).toContainText(c.about);
  await expect(page.getByTestId('chat-entry-start')).toHaveText(c.start);
  await startChat(page);

  await expect(bubble(page, c.greeting)).toBeVisible();
  await expect(bubble(page, QUESTIONS[0].text)).toHaveCount(1);
  await expect(progress(page)).toContainText('1');
  await say(page, 'Sí, tengo tres años de experiencia');
  await expect(progress(page)).toContainText('2');

  await say(page, OFF_TOPIC); // turno 2: variacao v0; a fala e a P2 saem no MESMO balao (a pergunta nao vem separada)
  await expect(bubble(page, c.offTopicV0)).toBeVisible();
  await expect(bubble(page, c.offTopicV0).filter({ hasText: QUESTIONS[1].text })).toHaveCount(1);
  await expect(bubble(page, QUESTIONS[1].text)).toHaveCount(2); // a P2 original + a fala que reconduz a ela
  await expect(progress(page)).toContainText('2');

  await say(page, CHANGE_PREVIOUS); // turno 3: variacao v1; a P1 volta a ser a ativa
  await expect(bubble(page, c.changeV1).filter({ hasText: QUESTIONS[0].text })).toBeVisible();
  await expect(progress(page)).toContainText('1');
  await say(page, 'Sí, en realidad tengo cuatro años de experiencia');
  await expect(progress(page)).toContainText('2');
  // Troca respondida: a volta a P2 leva a ponte (turno 4 -> v0), nao a pergunta seca.
  await expect(bubble(page, c.savedV0).filter({ hasText: QUESTIONS[1].text })).toBeVisible();
  await say(page, 'Sí, puedo los fines de semana');
  await expect(progress(page)).toContainText('3');
  await beforeLast(page); // com a ultima resposta a sessao fecha: olhar os baloes antes
  // A ultima resposta fecha a sessao: o composer some, entao nao ha "settle" do campo.
  await composer(page).click();
  await page.keyboard.type('Sí, tengo movilidad propia');
  await page.getByTestId('chat-send').click();
  return { w, job };
}

/** DF-41: o fecho e um balao da Luz NO CHAT. Falha de verdade se a pagina trocar o chat por outra tela. */
async function expectClosingBubble(page: Page, lang: Lang): Promise<void> {
  await expect(bubble(page, COPY[lang].closing)).toBeVisible({ timeout: 15_000 });
  expect((await bubbles(page)).filter((b) => b.kind === 'luz' && b.text.includes(COPY[lang].closing))).toHaveLength(1);
}

test.use({ video: 'on' });

test.describe('@prescreening chat da prestadora (CA-53, CA-54, CA-55)', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(120_000);

  test.afterAll(() => {
    cleanupService(workers, vacancies);
    vacancies.forEach((v) => cleanupMinimalVacancy(v));
    workers.forEach((w) => cleanupEligibilityWorker(w));
  });

  test('CA-54 guarda: nenhum código de intenção cru e nenhum "en línea"', async ({ browser }) => {
    // Um contexto por idioma: o login do emulador persiste no navegador, e a 2a prestadora precisa de sessao limpa.
    const baseURL = test.info().project.use.baseURL;
    let scans = 0;
    let last: Page | undefined;
    for (const lang of ['es', 'pt-BR'] as const) {
      const page = await (await browser.newContext({ baseURL })).newPage();
      last = page;
      const scan = async (): Promise<void> => {
        const text = await pageText(page);
        expect(text).not.toMatch(RAW_INTENT);
        expect(text).not.toMatch(ONLINE);
        scans += 1;
      };
      const w = await newNamedWorker();
      const job = newVacancy(`CASO E2E GUARDA ${lang}`);
      await loginAsEmulatorWorker(page, w, { lang });
      await openEntry(page, job);
      await startChat(page);
      await say(page, 'Sí, tengo experiencia previa');
      // 3 desvios seguidos (o 3o usa a fala de limite), depois uma resposta (zera a sequencia) e os outros 2.
      for (const m of [OFF_TOPIC, NOT_UNDERSTOOD, REPEAT]) { await say(page, m); await scan(); }
      await say(page, 'Sí, puedo los fines de semana');
      for (const m of [CHANGE_PREVIOUS, HINT]) { await say(page, m); await scan(); }
      expect(turnRows((await sessionOf(w.workerId, job)).id).map((t) => t.intent)).toEqual(
        ['ANSWER', 'OFF_TOPIC', 'NOT_UNDERSTOOD', 'REPEAT', 'ANSWER', 'CHANGE_PREVIOUS', 'HINT'],
      );
    }
    expect(scans).toBe(10);
    const page = last as Page;
    // Controle positivo: o mesmo regex ACHA a palavra plantada num no que o teste cria e remove.
    const planted = await page.evaluate(() => {
      const n = document.createElement('span');
      n.id = 'e2e-control';
      n.textContent = 'ANSWER en línea';
      document.body.appendChild(n);
      const text = document.body.innerText;
      n.remove();
      return text;
    });
    expect(planted).toMatch(RAW_INTENT);
    expect(planted).toMatch(ONLINE);
    expect(await pageText(page)).not.toMatch(RAW_INTENT);
    await expect(page).toHaveScreenshot('chat-guarda-pt-br.png', { maxDiffPixelRatio: 0.02 });
  });

  test('CA-54 limite: o 3º desvio seguido mostra a fala de limite e a sessão continua aberta', async ({ page }) => {
    const w = await newNamedWorker();
    const job = newVacancy('CASO E2E LIMITE');
    await loginAsEmulatorWorker(page, w);
    await openEntry(page, job);
    await startChat(page);
    for (let i = 0; i < 3; i += 1) await say(page, OFF_TOPIC);
    await expect(bubble(page, COPY.es.limitV1)).toBeVisible(); // turno 3 -> v1
    await expect(progress(page)).toContainText('1');
    await expect(page.getByTestId('chat-composer')).toBeVisible();

    const s = await sessionOf(w.workerId, job);
    // Aberta: so a 1a RESPOSTA leva INITIATED a IN_PROGRESS (`submit-answer.usecase.ts`); 3 desvios nao gravam resposta.
    expect(OPEN_STATES).toContain(s.state);
    expect(turnRows(s.id).map((t) => t.intent)).toEqual(['OFF_TOPIC', 'OFF_TOPIC', 'OFF_TOPIC']);
    expect(answerRows(s.id)).toHaveLength(0);
    await expect(page).toHaveScreenshot('chat-limite.png', { maxDiffPixelRatio: 0.02 });
  });

  test('CA-55: sair e voltar remonta o histórico', async ({ page }) => {
    const w = await newNamedWorker();
    const job = newVacancy('CASO E2E VOLTA CHAT');
    await loginAsEmulatorWorker(page, w);
    await openEntry(page, job);
    await startChat(page);
    await say(page, 'Sí, tengo experiencia previa');
    await say(page, OFF_TOPIC);
    const before = await bubbles(page);
    expect(before.some((b) => b.kind === 'deviation')).toBe(true);

    await page.reload();
    await expect(progress(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('chat-entry')).toHaveCount(0);
    await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
    const after = await bubbles(page);
    // O texto do desvio NAO volta (DF-38) e a Luz nao responde a quem nao esta na tela: some o balao do desvio E a fala dela
    // (os 2 ultimos de `before`); o resto volta igual, na mesma ordem (a variacao nao e sorteada).
    expect(after.some((b) => b.kind === 'deviation')).toBe(false);
    expect(before.slice(-2).map((b) => b.kind)).toEqual(['deviation', 'luz']);
    expect(after.map((b) => b.text)).toEqual(before.slice(0, -2).map((b) => b.text));
    expect(after.length).toBeGreaterThanOrEqual(4);
    expect(after.some((b) => b.text.includes(COPY.es.offTopicV0))).toBe(false);
    await expect(page).toHaveScreenshot('chat-volta.png', { maxDiffPixelRatio: 0.02 });
  });

  test('CA-53 pela borda: o texto do desvio não está no banco, no log do serviço nem no log da API', async ({ page }) => {
    const sentinel = 'SENTINELA-DESVIO-4K';
    const svcLog = process.env.PRESCREENING_SVC_LOG ?? '';
    expect(svcLog, 'PRESCREENING_SVC_LOG ausente: sem o log do servico a contagem 0 nao prova nada').not.toBe('');
    const occurrences = () => {
      const svc = readFileSync(svcLog, 'utf8');
      const bff = process.env.PRESCREENING_BFF_LOG ? readFileSync(process.env.PRESCREENING_BFF_LOG, 'utf8') : '';
      const api = execSync('docker logs p114-api 2>&1 | grep -c SENTINELA-DESVIO-4K || true', { stdio: 'pipe' }).toString().trim();
      return { svc: svc.split(sentinel).length - 1, bff: bff.split(sentinel).length - 1, api: Number(api), svcStarted: svc.includes('listening on') };
    };
    // O leitor acha: ele le o log de verdade (o servico imprime `listening on <porta>` ao subir).
    expect(occurrences().svcStarted).toBe(true);

    const w = await newNamedWorker();
    const job = newVacancy('CASO E2E SENTINELA');
    await loginAsEmulatorWorker(page, w);
    await openEntry(page, job);
    await startChat(page);
    await say(page, `${OFF_TOPIC} ${sentinel}`);
    const s = await sessionOf(w.workerId, job);
    expect(turnRows(s.id).map((t) => t.intent)).toEqual(['OFF_TOPIC']);
    expect(countText(s.id, sentinel)).toBe(0);
    expect(occurrences()).toMatchObject({ svc: 0, bff: 0, api: 0 });
    console.log(`[CA-53] desvio: banco=${countText(s.id, sentinel)} servico=${occurrences().svc} api=${occurrences().api}`);

    // Controle positivo: o MESMO sentinela dentro de um ANSWER aparece no banco (>= 1) e continua 0 nos logs.
    await say(page, `Sí, tengo experiencia ${sentinel}`);
    expect(countText(s.id, sentinel)).toBeGreaterThanOrEqual(1);
    expect(occurrences()).toMatchObject({ svc: 0, bff: 0, api: 0 });
    console.log(`[CA-53] controle ANSWER: banco=${countText(s.id, sentinel)} servico=${occurrences().svc} api=${occurrences().api}`);
    await expect(page).toHaveScreenshot('chat-ca53.png', { maxDiffPixelRatio: 0.02 });
  });

  // Os dois casos de jornada (que conferem o balao de fecho, DF-41) vao por ULTIMO: em modo serial uma falha pula o resto,
  // e a falha do fecho nao pode esconder o resultado dos outros casos.
  test('CA-54 es: entrada → saudação com o primeiro nome → resposta → desvio → troca → fecho', async ({ page }) => {
    const { w, job } = await journey(page, 'es');
    const s0 = await sessionOf(w.workerId, job);
    await expect.poll(() => sessionOf(w.workerId, job).then((s) => s.state), { timeout: 30_000 }).toBe('COMPLETED');

    // Oraculo no banco: 4 respostas (P1 revisao 1 e 2), 6 turnos, 1 veredito.
    const answers = answerRows(s0.id);
    expect(answers.map((a) => a.revision)).toEqual([1, 2, 1, 1]);
    expect(answers[0].questionId).toBe(answers[1].questionId);
    expect(new Set(answers.map((a) => a.questionId)).size).toBe(3);
    expect(turnRows(s0.id).map((t) => t.intent)).toEqual(['ANSWER', 'OFF_TOPIC', 'CHANGE_PREVIOUS', 'ANSWER', 'ANSWER', 'ANSWER']);
    await expect.poll(() => verdictOf(s0.id), { timeout: 30_000 }).not.toBeNull();
    expect(verdictOf(s0.id)).toBe('QUALIFIED');

    // A prestadora nunca ve nota nem veredito.
    expect(await pageText(page)).not.toMatch(/calificad|rechazad|\d+\s*\/\s*10/i);
    await expectClosingBubble(page, 'es');
    await expect(page).toHaveScreenshot('chat-es-fecho.png', { maxDiffPixelRatio: 0.02 });
  });

  test('CA-54 pt-BR: o mesmo percurso com localStorage.i18nextLng = pt-BR', async ({ page }) => {
    const { w, job } = await journey(page, 'pt-BR', async (pg) => {
      // Balao da Luz que nao e pergunta da vaga (a pergunta e dado da vaga, em espanhol) nao tem espanhol.
      const luz = (await bubbles(pg)).filter((b) => b.kind === 'luz' && !QUESTIONS.some((q) => q.text === b.text));
      expect(luz.length).toBeGreaterThanOrEqual(3);
      const own = (x: string) => QUESTIONS.reduce((r, q) => r.replace(q.text, ''), x); // a pergunta e dado da vaga (espanhol)
      for (const b of luz) expect(own(b.text)).not.toMatch(COPY['pt-BR'].shown);
      await expect(bubble(pg, COPY['pt-BR'].offTopicV0)).toBeVisible();
      await expect(bubble(pg, COPY['pt-BR'].changeV1)).toBeVisible();
    });
    await expect.poll(() => sessionOf(w.workerId, job).then((s) => s.state), { timeout: 30_000 }).toBe('COMPLETED');
    await expectClosingBubble(page, 'pt-BR');
    await expect(page).toHaveScreenshot('chat-pt-br-fecho.png', { maxDiffPixelRatio: 0.02 });
  });
});
