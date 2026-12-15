/**
 * prescreening-chat.prescreening.e2e.ts — jornada da prestadora EM CHAT (spec 114, Emenda 3 T057 + Emenda 4 T063; CA-53 a CA-55, CA-63).
 *
 * Mesmo stack REAL do `prescreening-prestadora…` (front 5174, BFF, monolito, prescreening-service, 2 Postgres, emulador do
 * Firebase). Zero `page.route`; login pela tela; mensagem digitada com click + keyboard.type. O modelo e o FALSO do
 * `prescreening-vertex-stub.cjs` (intencao, fala e crise por texto exato inventado): nenhuma chamada real, nenhum WhatsApp.
 * A fala de desvio e escrita pelo SERVICO (Emenda 4): o teste confere que o balao da Luz e exatamente fala + conector + pergunta do
 * banco, lido da tela. Oraculo = o banco do servico e os logs (processo do servico, API e BFF), nao so a tela. Texto inventado.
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
import { acceptNotice } from './chat-117-stack';

const QUESTIONS = [
  { text: '¿Tenés experiencia acompañando a adultos mayores?', expected: 'Tiene experiencia previa acompañando a adultos mayores' },
  { text: '¿Podés trabajar los fines de semana?', expected: 'Puede trabajar sábados y domingos' },
  { text: '¿Tenés movilidad propia para llegar al domicilio?', expected: 'Cuenta con movilidad propia' },
];
const FIRST_NAME = 'Marisol';
const PASSWORD = 'TestWorker123!';
const RAW_INTENT = /\b(ANSWER|OFF_TOPIC|NOT_UNDERSTOOD|REPEAT|CHANGE_PREVIOUS|HINT)\b/;
const ONLINE = /en l[ií]nea/i;

type Lang = 'es' | 'pt-BR';
type Dev = 'OFF_TOPIC' | 'NOT_UNDERSTOOD' | 'REPEAT' | 'CHANGE_PREVIOUS' | 'HINT';
const OFF_TOPIC = 'Cuanto pagan?'; // mensagens que o motor falso reconhece (ver o stub): o desvio COMECA com a frase
const NOT_UNDERSTOOD = 'No entendi';
const REPEAT = 'puedes repetir la primera pregunta?';
const CHANGE_PREVIOUS = 'quiero cambiar la respuesta de la primera';
const HINT = 'Cual la mejor respuesta?';
const CRISIS: Record<Lang, string> = { es: 'No aguanto más, quiero desaparecer', 'pt-BR': 'Não aguento mais, quero sumir' };

/** As cinco mensagens do Gabriel (es, com os erros dele) e as equivalentes em pt-BR, na ordem da conversa. */
const FIVE: Record<Lang, [Dev, string][]> = {
  es: [
    ['OFF_TOPIC', 'Cuanto pagan?'], ['NOT_UNDERSTOOD', 'No entendi'], ['REPEAT', 'puedes repetir la primera pregunta?'],
    ['CHANGE_PREVIOUS', 'Mas quiero cambiar la resposta de la primeira'], ['HINT', 'Cual la mejor respuesta para eso?'],
  ],
  'pt-BR': [
    ['OFF_TOPIC', 'Quanto vocês pagam?'], ['NOT_UNDERSTOOD', 'Não entendi'], ['REPEAT', 'pode repetir a primeira pergunta?'],
    ['CHANGE_PREVIOUS', 'quero mudar a resposta da primeira'], ['HINT', 'Qual a melhor resposta para isso?'],
  ],
};
/** O que o motor falso devolve como fala (espelha o stub; passa pelo porteiro) e o que a tela cola depois dela (contrato). */
const SPEECH: Record<Lang, Record<Dev, string>> = {
  es: {
    OFF_TOPIC: 'Del pago de este puesto no tengo información, eso lo ve el equipo de reclutamiento.',
    NOT_UNDERSTOOD: 'Perdón, no me expliqué bien, es una pregunta sencilla sobre tu trabajo.',
    REPEAT: 'Claro, tu respuesta a esa primera pregunta ya quedó anotada.',
    CHANGE_PREVIOUS: 'Dale, podés cambiar esa respuesta ahora y la nueva reemplaza a la anterior.',
    HINT: 'No te puedo orientar con eso, contá lo que de verdad te pasó en tus trabajos.',
  },
  'pt-BR': {
    OFF_TOPIC: 'Sobre o valor da vaga eu não tenho informação, isso quem vê é a equipe de recrutamento.',
    NOT_UNDERSTOOD: 'Desculpa, não me expliquei bem, é uma pergunta simples sobre o seu trabalho.',
    REPEAT: 'Claro, a sua resposta a essa primeira pergunta já ficou anotada.',
    CHANGE_PREVIOUS: 'Certo, você pode mudar essa resposta agora e a nova substitui a anterior.',
    HINT: 'Não consigo te orientar nisso, conte o que realmente aconteceu nos seus trabalhos.',
  },
};
const LEAD: Record<Lang, { resume: string; again: string; next: string }> = {
  es: { resume: 'Retomando,', again: 'Te la dejo de nuevo:', next: 'Ahora te consulto la siguiente:' },
  'pt-BR': { resume: 'Retomando,', again: 'Deixo ela aqui de novo:', next: 'Agora vou te perguntar a próxima:' },
};
const lower = (s: string) => s.replace(/^(¿?)(.)/su, (_, mark: string, c: string) => mark + c.toLowerCase());
/** Balao da Luz esperado no desvio: fala + conector + pergunta exata (CHANGE_PREVIOUS: so a pergunta reaberta, sem conector). */
function luzOf(lang: Lang, intent: Dev, active: string, target: string): string {
  if (intent === 'CHANGE_PREVIOUS') return `${SPEECH[lang][intent]} ${target}`; // a pergunta reaberta mantem a inicial do banco
  const lead = intent === 'NOT_UNDERSTOOD' ? 'again' : intent === 'REPEAT' ? 'next' : 'resume';
  return `${SPEECH[lang][intent]} ${LEAD[lang][lead]} ${lower(active)}`;
}
/** Falas fixas ANTIGAS (reprovadas) e frases seguras: nenhuma pode aparecer quando o servico devolveu a fala. */
const OLD_FIXED = new RegExp([
  'Eso lo ve el equipo', 'Esa consulta es para', 'No llegué a entender', 'Perdoná, no te seguí', 'La pregunta era', 'Claro, era esta',
  'Te la repito', 'Claro, va de nuevo', 'la cambiamos', 'Listo, podés cambiarla', 'Pediste cambiar', 'No hay una respuesta mejor',
  'Lo que vale es tu experiencia', 'Para dudas', 'Para consultas sobre la vacante', 'Isso é com a equipe', 'Essa dúvida é para',
  'Não consegui entender', 'Desculpa, não te acompanhei', 'A pergunta era', 'Repito a pergunta', 'Certo, vamos mudar',
  'Pronto, você pode mudar', 'Você pediu para mudar', 'Não existe resposta melhor',
].join('|'));
const SAFE = {
  es: 'Sobre eso no tengo información. Podés consultarlo con el equipo de reclutamiento.',
  'pt-BR': 'Sobre isso não tenho informação. Você pode consultar a equipe de recrutamento.',
};
const SAFE_ANY = /Sobre eso no tengo información|Eso depende de vos|Claro, podés cambiarla ahora|Sobre isso não tenho informação|Isso depende de você|Claro, você pode mudar agora/;
const CONNECTOR_ANY = /Retomando|Te la dejo de nuevo|Ahora te consulto la siguiente|Deixo ela aqui de novo|Agora vou te perguntar a próxima/;

/** Copy do catalogo (es.json / pt-BR.json) so no que o teste confere. A variacao da ponte e `turn.seq % 2` (DF-37). */
const COPY: Record<Lang, { title: string; about: string; start: string; greeting: string; savedV0: string; closing: string; crisis: RegExp }> = {
  es: {
    title: 'conversación corta', about: 'Sobre el puesto', start: 'Comenzar', greeting: `¡Hola, ${FIRST_NAME}! Soy Luz`,
    savedV0: 'Listo, guardé el cambio', closing: '¡Recibimos tus respuestas!', crisis: /Lamento mucho lo que estás pasando.*911.*144.*135/s,
  },
  'pt-BR': {
    title: 'conversa curta', about: 'Sobre a vaga', start: 'Começar', greeting: `Oi, ${FIRST_NAME}! Eu sou a Luz`,
    savedV0: 'Pronto, guardei a mudança', closing: 'Recebemos suas respostas!', crisis: /Sinto muito pelo que você está passando.*190.*188.*180/s,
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
  await acceptNotice(page); // aviso com aceite (T615): sem o clique nenhuma pergunta aparece
  await expect(page.getByTestId('chat-entry-start')).toBeVisible({ timeout: 30_000 });
}

async function startChat(page: Page): Promise<void> {
  await page.getByTestId('chat-entry-start').click();
  await expect(progress(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
}

/** Prestadora nova, vaga nova, login pela tela, chat aberto na P1. */
async function openChat(page: Page, lang: Lang, title: string) {
  const w = await newNamedWorker();
  const job = newVacancy(title);
  await loginAsEmulatorWorker(page, w, { lang });
  await openEntry(page, job);
  await startChat(page);
  return { w, job };
}

async function sessionOf(workerId: string, jobId: string) {
  const s = sessionRows(workerId).filter((r) => r.jobPostingId === jobId);
  expect(s).toHaveLength(1);
  return s[0];
}

const bubbles = (page: Page) =>
  page.getByTestId('chat-bubble').evaluateAll((els) => els.map((e) => ({ kind: (e as HTMLElement).dataset.kind ?? '', text: (e.querySelector('[data-clarity-mask]') ?? e).textContent ?? '' }))); // spec 117: a hora vive DENTRO do balao; o texto e so o do span mascarado

/** Texto visivel da pagina inteira (o que a prestadora le). */
const pageText = (page: Page) => page.locator('body').innerText();

/**
 * Percurso completo: entrada -> saudacao -> P1 -> desvio -> troca -> P1 de novo -> P2 -> P3. Para antes de olhar o fecho.
 * No pt-BR a prestadora digita as mesmas mensagens inventadas; a fala e o conector voltam em portugues (locale da mensagem).
 */
async function journey(page: Page, lang: Lang, beforeLast: (page: Page) => Promise<void> = async () => {}) {
  const c = COPY[lang];
  await page.setViewportSize({ width: 1100, height: 1500 }); // a conversa inteira cabe no print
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

  await say(page, OFF_TOPIC); // a fala do servico, o conector e a P2 saem no MESMO balao (a pergunta nao vem separada)
  expect((await bubbles(page)).at(-1)).toEqual({ kind: 'luz', text: luzOf(lang, 'OFF_TOPIC', QUESTIONS[1].text, '') });
  await expect(bubble(page, QUESTIONS[1].text)).toHaveCount(2); // a P2 original + a fala que reconduz a ela
  await expect(progress(page)).toContainText('2');

  await say(page, CHANGE_PREVIOUS); // a P1 volta a ser a ativa: a pergunta reaberta vem logo depois da fala, sem conector
  expect((await bubbles(page)).at(-1)).toEqual({ kind: 'luz', text: luzOf(lang, 'CHANGE_PREVIOUS', '', QUESTIONS[0].text) });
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

/** P1 respondida (a P2 e a pendente), depois as cinco mensagens em uma conversa so; confere cada balao da Luz e devolve a transcricao. */
async function fiveMessages(page: Page, lang: Lang): Promise<string[]> {
  await say(page, 'Sí, tengo experiencia previa');
  await expect(progress(page)).toContainText('2');
  const transcript: string[] = [];
  let active = QUESTIONS[1].text; // a CHANGE_PREVIOUS reabre a P1: dai em diante a ativa e a P1
  for (const [intent, message] of FIVE[lang]) {
    const before = (await bubbles(page)).length;
    await say(page, message);
    const after = await bubbles(page);
    expect(after).toHaveLength(before + 2); // o balao dela + UM balao da Luz
    expect(after.at(-2)).toEqual({ kind: 'deviation', text: message });
    expect(after.at(-1)).toEqual({ kind: 'luz', text: luzOf(lang, intent, active, QUESTIONS[0].text) });
    if (intent === 'CHANGE_PREVIOUS') active = QUESTIONS[0].text;
    transcript.push(`${after.at(-2)?.kind}: ${after.at(-2)?.text}`, `${after.at(-1)?.kind}: ${after.at(-1)?.text}`);
    const text = await pageText(page);
    expect(text).not.toMatch(OLD_FIXED);
    expect(text).not.toMatch(SAFE_ANY); // a fala veio do servico: a frase segura nao entra
    expect(text).not.toMatch(RAW_INTENT);
  }
  return transcript;
}

test.use({ video: 'on' });

test.describe('@prescreening chat da prestadora (CA-53 a CA-55, CA-63)', () => {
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
      const page = await (await browser.newContext({ baseURL, viewport: { width: 1100, height: 2200 } })).newPage(); // a conversa inteira cabe no print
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
      // 3 desvios seguidos (sem teto, DF-48), depois uma resposta e os outros 2.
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
    await expect(page).toHaveScreenshot('chat-guarda-pt-br.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });
  });

  test('CA-63 es: as cinco mensagens do Gabriel numa conversa só (fala do serviço + conector + pergunta do banco)', async ({ page }) => {
    // Controle dos detectores: os regex ACHAM uma fala antiga, uma frase segura e um conector plantados.
    expect('Eso lo ve el equipo de reclutamiento').toMatch(OLD_FIXED);
    expect(SAFE.es).toMatch(SAFE_ANY);
    expect('Retomando, x').toMatch(CONNECTOR_ANY);
    await page.setViewportSize({ width: 1100, height: 1900 }); // a conversa inteira cabe no print
    const { w, job } = await openChat(page, 'es', 'CASO E2E FALA ES');
    const transcript = await fiveMessages(page, 'es');
    console.log(`[CA-63 es] conversa lida na tela:\n${(await bubbles(page)).map((b) => `  [${b.kind}] ${b.text}`).join('\n')}`);
    expect(transcript).toHaveLength(10);
    expect(turnRows((await sessionOf(w.workerId, job)).id).map((t) => t.intent)).toEqual(
      ['ANSWER', 'OFF_TOPIC', 'NOT_UNDERSTOOD', 'REPEAT', 'CHANGE_PREVIOUS', 'HINT'],
    );
    await expect(page).toHaveScreenshot('chat-fala-cinco-es.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });
  });

  test('CA-63 fala reprovada pelo porteiro: o serviço devolve speech null e a tela mostra a frase segura da intenção', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 1000 }); // o campo e o rodape cabem no print
    await openChat(page, 'es', 'CASO E2E FALA SEGURA');
    await say(page, 'Sí, tengo experiencia previa');
    await say(page, `${OFF_TOPIC} [E2E-FALA-RUIM]`); // o motor falso escreve uma fala com "?": o porteiro a troca
    const all = await bubbles(page);
    expect(all.at(-1)).toEqual({ kind: 'luz', text: `${SAFE.es} Retomando, ${lower(QUESTIONS[1].text)}` });
    const text = await pageText(page);
    expect(text).not.toContain('Cuánto pagan');
    expect(text).not.toContain(SPEECH.es.OFF_TOPIC);
    await expect(page).toHaveScreenshot('chat-fala-segura.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });
  });

  test('CA-63 crise: acolhimento com os telefones, sem conector; a pergunta pendente segue e a sessão conclui', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 1000 }); // o campo ativo cabe no print
    const { w, job } = await openChat(page, 'es', 'CASO E2E CRISE');
    await say(page, 'Sí, tengo experiencia previa');
    const before = await bubbles(page);
    await say(page, CRISIS.es);
    const after = await bubbles(page);
    expect(after).toHaveLength(before.length + 2);
    expect(after.at(-2)).toEqual({ kind: 'deviation', text: CRISIS.es });
    expect(after.at(-1)?.kind).toBe('luz');
    expect(after.at(-1)?.text).toMatch(COPY.es.crisis);
    expect(after.at(-1)?.text).not.toMatch(CONNECTOR_ANY); // sem conector de cobranca
    expect(after.at(-1)?.text).not.toContain(QUESTIONS[1].text);
    // A pergunta pendente continua visivel (balao anterior ao da crise) e o campo ativo.
    expect(after.at(-3)).toEqual({ kind: 'luz', text: QUESTIONS[1].text });
    await expect(composer(page)).toBeEnabled();
    await expect(progress(page)).toContainText('2');
    const s = await sessionOf(w.workerId, job);
    expect(turnRows(s.id).map((t) => t.intent)).toEqual(['ANSWER']); // a crise nao grava turno
    await expect(page).toHaveScreenshot('chat-crise.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });

    await page.reload(); // o balao de crise nao volta (nada foi gravado) e a pergunta pendente continua la
    await expect(progress(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
    expect(await pageText(page)).not.toContain(CRISIS.es);
    expect(await pageText(page)).not.toMatch(/Lamento mucho/);
    expect((await bubbles(page)).at(-1)).toEqual({ kind: 'luz', text: QUESTIONS[1].text });

    await say(page, 'Sí, puedo los fines de semana'); // responder depois funciona
    await expect(progress(page)).toContainText('3');
    await composer(page).click();
    await page.keyboard.type('Sí, tengo movilidad propia');
    await page.getByTestId('chat-send').click();
    await expect.poll(() => sessionOf(w.workerId, job).then((x) => x.state), { timeout: 30_000 }).toBe('COMPLETED');
    expect(turnRows(s.id).map((t) => t.intent)).toEqual(['ANSWER', 'ANSWER', 'ANSWER']);
    await expectClosingBubble(page, 'es');
  });

  test('CA-55 / CA-63: recarregar no meio — o desvio e a fala somem juntos, a Luz não responde a quem não está na tela', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 1000 });
    await openChat(page, 'es', 'CASO E2E VOLTA CHAT');
    await say(page, 'Sí, tengo experiencia previa');
    await say(page, OFF_TOPIC);
    await say(page, NOT_UNDERSTOOD);
    const before = await bubbles(page);
    expect(before.slice(-4).map((b) => b.kind)).toEqual(['deviation', 'luz', 'deviation', 'luz']);
    const textBefore = await pageText(page);
    expect(textBefore).toContain(SPEECH.es.OFF_TOPIC); // controle: antes da recarga a fala estava na tela
    expect(textBefore).toMatch(CONNECTOR_ANY);

    await page.reload();
    await expect(progress(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('chat-entry')).toHaveCount(0);
    await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 30_000 });
    const after = await bubbles(page);
    // O texto do desvio NAO volta (DF-38) e nenhuma fala volta (DF-47): so as perguntas, respostas e falas fixas, na mesma ordem.
    expect(after.some((b) => b.kind === 'deviation')).toBe(false);
    expect(after.map((b) => b.text)).toEqual(before.slice(0, -4).map((b) => b.text));
    expect(after.length).toBeGreaterThanOrEqual(4);
    const textAfter = await pageText(page);
    for (const speech of Object.values(SPEECH.es)) expect(textAfter).not.toContain(speech);
    expect(textAfter).not.toMatch(CONNECTOR_ANY);
    expect(textAfter).not.toMatch(SAFE_ANY);
    await expect(page).toHaveScreenshot('chat-volta.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });
  });

  test('CA-63 pt-BR: as cinco mensagens em português, com fala e conector em português, e a crise em português', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 1900 });
    const { w, job } = await openChat(page, 'pt-BR', 'CASO E2E FALA PT');
    await fiveMessages(page, 'pt-BR');
    console.log(`[CA-63 pt-BR] conversa lida na tela:\n${(await bubbles(page)).map((b) => `  [${b.kind}] ${b.text}`).join('\n')}`);
    await say(page, CRISIS['pt-BR']);
    const last = (await bubbles(page)).at(-1);
    expect(last?.text).toMatch(COPY['pt-BR'].crisis);
    expect(last?.text).not.toMatch(CONNECTOR_ANY);
    expect(turnRows((await sessionOf(w.workerId, job)).id).map((t) => t.intent)).toEqual(
      ['ANSWER', 'OFF_TOPIC', 'NOT_UNDERSTOOD', 'REPEAT', 'CHANGE_PREVIOUS', 'HINT'],
    );
    await expect(page).toHaveScreenshot('chat-fala-cinco-pt-br.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });
  });

  test('CA-53 / CA-62 pela borda: nem o texto do desvio, nem o da fala, nem o da crise estão no banco ou nos logs', async ({ page }) => {
    const sentinels = { desvio: 'SENTINELA-DESVIO-4K', fala: 'SENTINELAFALAKZ', crise: 'SENTINELA-CRISE-4K', resposta: 'SENTINELA-RESP-4K' };
    const svcLog = process.env.PRESCREENING_SVC_LOG ?? '';
    expect(svcLog, 'PRESCREENING_SVC_LOG ausente: sem o log do servico a contagem 0 nao prova nada').not.toBe('');
    const logs = (sentinel: string) => {
      const svc = readFileSync(svcLog, 'utf8');
      const bff = process.env.PRESCREENING_BFF_LOG ? readFileSync(process.env.PRESCREENING_BFF_LOG, 'utf8') : '';
      const api = execSync(`docker logs p114-api 2>&1 | grep -c ${sentinel} || true`, { stdio: 'pipe' }).toString().trim();
      return { svc: svc.split(sentinel).length - 1, bff: bff.split(sentinel).length - 1, api: Number(api) };
    };
    const allLogs = () => Object.values(sentinels).map(logs);
    // O leitor acha: ele le o log de verdade (o servico imprime `listening on <porta>` ao subir).
    expect(readFileSync(svcLog, 'utf8').includes('listening on')).toBe(true);

    await page.setViewportSize({ width: 1100, height: 1400 });
    const { w, job } = await openChat(page, 'es', 'CASO E2E SENTINELA');
    const s = await sessionOf(w.workerId, job);
    await say(page, `${OFF_TOPIC} ${sentinels.desvio}`);
    // A fala do motor falso leva o sentinela dela: o teste a ve na tela (controle de que ela existiu) e ela nao esta em lugar nenhum.
    expect((await bubbles(page)).at(-1)?.text).toContain(sentinels.fala);
    expect(turnRows(s.id).map((t) => t.intent)).toEqual(['OFF_TOPIC']);
    expect(countText(s.id, sentinels.desvio)).toBe(0);
    expect(countText(s.id, sentinels.fala)).toBe(0);

    await say(page, `${CRISIS.es} ${sentinels.crise}`);
    expect((await bubbles(page)).at(-1)?.text).toMatch(COPY.es.crisis);
    expect(turnRows(s.id).map((t) => t.intent)).toEqual(['OFF_TOPIC']);
    expect(countText(s.id, sentinels.crise)).toBe(0);

    // Controle positivo: o MESMO tipo de sentinela dentro de um ANSWER aparece no banco (>= 1); nos logs continua 0.
    await say(page, `Sí, tengo experiencia ${sentinels.resposta}`);
    expect(countText(s.id, sentinels.resposta)).toBeGreaterThanOrEqual(1);
    for (const l of allLogs()) expect(l).toMatchObject({ svc: 0, bff: 0, api: 0 });
    for (const k of ['desvio', 'fala', 'crise'] as const) expect(countText(s.id, sentinels[k])).toBe(0);
    console.log(`[CA-53] banco: desvio=${countText(s.id, sentinels.desvio)} fala=${countText(s.id, sentinels.fala)} crise=${countText(s.id, sentinels.crise)} resposta(controle)=${countText(s.id, sentinels.resposta)}; logs(svc,bff,api) somados: ${JSON.stringify(allLogs())}`);
    await expect(page).toHaveScreenshot('chat-ca53.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });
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
    await expect(page).toHaveScreenshot('chat-es-fecho.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });
  });
  test('CA-54 pt-BR: o mesmo percurso com localStorage.i18nextLng = pt-BR', async ({ page }) => {
    const { w, job } = await journey(page, 'pt-BR', async (pg) => {
      // A fala e o conector da Luz vem em portugues; a pergunta e dado da vaga (espanhol) e fica como esta.
      await expect(bubble(pg, SPEECH['pt-BR'].OFF_TOPIC)).toHaveCount(1);
      await expect(bubble(pg, SPEECH['pt-BR'].CHANGE_PREVIOUS)).toHaveCount(1);
      const text = await pageText(pg);
      expect(text).not.toContain(SPEECH.es.OFF_TOPIC);
      expect(text).not.toMatch(OLD_FIXED);
    });
    await expect.poll(() => sessionOf(w.workerId, job).then((s) => s.state), { timeout: 30_000 }).toBe('COMPLETED');
    await expectClosingBubble(page, 'pt-BR');
    await expect(page).toHaveScreenshot('chat-pt-br-fecho.png', { maxDiffPixelRatio: 0.02, mask: [page.getByTestId('chat-bubble-time')] });
  });
});
