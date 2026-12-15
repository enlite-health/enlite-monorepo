/**
 * talentum-paridade-120.prescreening.e2e.ts — paridade do pre-screening nosso com o da Talentum (spec 120, T706; CA-11, CA-12).
 *
 * Ponta a ponta PELA TELA, na pilha real de `scripts/prescreening-stack-up.sh` (monolito + 2 Postgres + emulador de auth +
 * prescreening-service + backoffice-bff, motor atras do stub de Vertex):
 *   operador monta as perguntas (texto, resposta esperada, peso) e clica Publicar -> o monolito carrega o questionario no servico REAL
 *   -> prestadora (conta do emulador) abre o chat e responde -> o stub de Vertex da as notas -> veredito -> a ponte entrega o evento da
 *   outbox ao monolito -> o Kanban mostra o card na coluna certa, com selo e nota.
 * Cenarios: QUALIFIED, NOT_QUALIFIED, IN_DOUBT (CA-12), retirada, coluna intermediaria (chat comecado e nao concluido), intervalo
 * concluido -> veredito (selo "Analizando..."), e o selo e o motivo do card Talentum (webhook de teste) iguais aos do card do servico
 * nos 3 vereditos (CA-11). Os selos dizem "Preselección:" (ordem do dono: a operacao nao ve mais "Talentum"). Zero `page.route`; gesto humano (click + keyboard.type); texto de pergunta/resposta INVENTADO.
 * A vaga nasce por SQL (ja com descricao salva) em todos os cenarios, EXCETO o "passo 1": nele o operador clica o foguete na ficha do
 * paciente e cria a vaga pelo passo 1 da tela (a IA do passo 2 responde pelo stub de Vertex do monolito); so o paciente e o servico
 * contratado sao semeados por SQL.
 * Regra do motor que decide os cenarios (domain/verdict do servico): `no` em pergunta Requerida = NOT_QUALIFIED; media >= corte + faixa
 * (3,75 + 0,95) = QUALIFIED; abaixo disso, sem requerida reprovada, = IN_DOUBT. O stub de Vertex da nota 8 e `si` a toda resposta e
 * nota 1 e `no` a quem leva o marcador `[E2E-NO]`.
 */
import { test, expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import {
  insertAptoWorker, insertMinimalVacancy, cleanupEligibilityWorker, cleanupMinimalVacancy,
} from '../helpers/eligibility-worker-helper';
import { monolithSql, serviceSql, sessionRows, verdictOf, outboxTypes, encuadreOf, cleanupService } from '../helpers/prescreening-stack-helper';
import { loginAsEmulatorWorker } from '../helpers/prescreening-worker-login';
import { loginComoHumano } from '../helpers/login-humano';
import { insertTestPatient } from '../helpers/db-test-helper';
import { runSQL, cleanupPatientDeep } from '../helpers/patient-detail-a-helper';
import { seedContractedService } from '../helpers/vincular-vaga-e2e-helper';
import { RECRUITMENT_SQL_COLUMNS, RECRUITMENT_SQL_VALUES } from '../helpers/recruitment-fields-e2e';
import { ensureDefaultCountries } from '../helpers/country-grant-e2e';
import { serveTalentumStub } from '../helpers/prescreening-talentum-stub';
import { flushOutbox } from '../helpers/prescreening-outbox-bridge';
import { sendTalentumWebhook, type TalentumWebhookOpts } from '../helpers/talentumWebhookHelper';
import {
  ChatPrestadoraPage, CriaVagaPeloPasso1Page, KanbanVagaPage, OperadorTalentumConfigPage, type PerguntaDoOperador,
} from './talentum-paridade-120-pages';

const OPERADOR = { email: 'operador.paridade120@e2e.test', nome: 'Operador Paridade 120' };
const MARCA_NO = '[E2E-NO]';
const BOA = ['Sí, tengo mucha experiencia', 'Sí, puedo los sábados y domingos'];

const P_EXPERIENCIA = '¿Tenés experiencia acompañando a adultos mayores?';
const P_FINDE = '¿Podés trabajar los fines de semana?';
const R_EXPERIENCIA = 'Tiene experiencia previa con adultos mayores';
const R_FINDE = 'Puede trabajar sábados y domingos';

interface Estado { vaga: string; w: { workerId: string; email: string }; wja: string; titulo: string }
let qualificada: Estado | undefined;
let emDuvida: Estado | undefined;
let recusada: Estado | undefined;
const vagas: string[] = [];
const prestadoras: string[] = [];
const pacientes: string[] = [];

/** O titulo fica o que o monolito gera (`CASO <n>-<m>`): o webhook da Talentum resolve a vaga por ele. */
function novaVaga(): string {
  const id = insertMinimalVacancy({ includeInPublicListing: true });
  monolithSql(`UPDATE job_postings SET talentum_description = 'Descripcion inventada para el e2e de paridad' WHERE id = '${id}'`);
  vagas.push(id);
  return id;
}

/** Operador entra pela tela de login. O ABAC do monolito exige pais por GRUPO (claim sozinha da 403 COUNTRY_SCOPE_REQUIRED). */
async function loginOperador(page: Page): Promise<void> {
  await loginComoHumano(page, OPERADOR.email, OPERADOR.nome, 'AR');
  const [[uid]] = monolithSql(`SELECT firebase_uid FROM users WHERE email = '${OPERADOR.email}'`);
  ensureDefaultCountries(uid, 'admin', []);
}

/** Contexto novo (operador e prestadora nao dividem sessao do Firebase). */
async function comoOperador<T>(browser: Browser, fn: (page: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext({ baseURL: process.env.PW_BASE_URL });
  try {
    const page = await ctx.newPage();
    await loginOperador(page);
    return await fn(page);
  } finally {
    await ctx.close();
  }
}

/** Operador monta as perguntas pela tela e Publica; confere no banco do SERVICO que a copia tem o que ele digitou. */
async function operadorPublica(browser: Browser, vacancyId: string, perguntas: PerguntaDoOperador[]): Promise<void> {
  await comoOperador(browser, async (page) => {
    const tela = new OperadorTalentumConfigPage(page, vacancyId);
    await tela.open();
    await tela.fill(perguntas);
    await tela.publicar();
  });
  confereCopia(vacancyId, perguntas);
}

/** A copia do questionario no banco do SERVICO tem o que o operador digitou (texto, peso, requerida). */
function confereCopia(vacancyId: string, perguntas: PerguntaDoOperador[]): void {
  const copia = serviceSql(
    `SELECT q.weight, q.expected_response, q.required FROM prescreening.question q
       JOIN prescreening.questionnaire_version v ON v.id = q.questionnaire_version_id
      WHERE v.job_posting_id = '${vacancyId}' AND v.version = (SELECT max(version) FROM prescreening.questionnaire_version WHERE job_posting_id = '${vacancyId}')
      ORDER BY q.position`,
  );
  expect(copia.map(([weight, expected, required]) => [Number(weight), expected, required === 't'])).toEqual(
    perguntas.map((q) => [q.weight, q.expected, q.required ?? false]),
  );
}

function novaPrestadora() {
  const w = insertAptoWorker();
  prestadoras.push(w.workerId);
  return w;
}

/** Prestadora entra pela tela de login, abre o chat da vaga e responde na ordem; devolve a sessao do servico. */
async function prestadoraResponde(page: Page, w: { workerId: string; email: string }, jobId: string, respostas: string[]) {
  await loginAsEmulatorWorker(page, w);
  const chat = new ChatPrestadoraPage(page);
  await chat.abrir(jobId);
  for (const [i, texto] of respostas.entries()) {
    await expect(chat.progress()).toHaveText(`Pregunta ${i + 1} de ${respostas.length}`);
    await chat.responder(texto);
  }
  await expect(chat.fecho()).toBeVisible({ timeout: 30_000 });
  const s = sessionRows(w.workerId).filter((r) => r.jobPostingId === jobId);
  expect(s).toHaveLength(1);
  return s[0];
}

const PERGUNTAS_QUALIFICA: PerguntaDoOperador[] = [
  { text: P_EXPERIENCIA, expected: R_EXPERIENCIA, weight: 7 }, { text: P_FINDE, expected: R_FINDE, weight: 3 },
];
const PARTNER_KEY = 'e2e-talentum';

const etapaNoBanco = (wja: string): string =>
  monolithSql(`SELECT application_funnel_stage FROM worker_job_applications WHERE id = '${wja}'`)[0][0];

const wjaOf = (workerId: string, jobId: string): string => {
  const rows = monolithSql(`SELECT id FROM worker_job_applications WHERE worker_id = '${workerId}' AND job_posting_id = '${jobId}'`);
  expect(rows).toHaveLength(1);
  return rows[0][0];
};

/**
 * Card de OUTRA prestadora na mesma vaga, criado pelo webhook da Talentum (o caminho antigo): o termo de comparacao da paridade.
 * Fora do modo mock de auth o webhook exige `X-Partner-Key` de parceiro cadastrado (a consulta ao Google e respondida pelo preload
 * `prescreeningOidcPreload.js`: chave `e2e-talentum` -> `talentum-e2e`; o parceiro e semeado no beforeAll).
 */
async function cardTalentum(
  request: APIRequestContext, vaga: { vaga: string; titulo: string },
  eventos: Array<Pick<TalentumWebhookOpts, 'subtype' | 'statusLabel' | 'score'>>,
): Promise<string> {
  const w = novaPrestadora();
  const sufixo = `${Date.now().toString(36)}-${w.workerId.slice(0, 8)}`;
  for (const ev of eventos) {
    expect(await sendTalentumWebhook(request, {
      prescreeningId: `presc-e2e-120-${sufixo}`, prescreeningName: vaga.titulo, profileId: `prof-e2e-120-${sufixo}`,
      profileEmail: w.email, profilePhone: w.phone ?? '', profileFirstName: 'Marisol', profileLastName: 'Teste',
      partnerKey: PARTNER_KEY, ...ev,
    })).toBe(200);
  }
  return wjaOf(w.workerId, vaga.vaga);
}

const tituloDe = (vaga: string): string => monolithSql(`SELECT title FROM job_postings WHERE id = '${vaga}'`)[0][0];

/** O que o monolito deve mostrar para cada veredito do servico (`selo`/`motivo: null` = o card nao leva selo/motivo). */
interface Esperado { veredito: string; coluna: string; selo: string | null; motivo: string | null; nota: string }

/** Padrao: vaga por SQL + operador monta e Publica. O cenario do passo 1 troca isto por `operadorCriaEPublica`. */
type PreparaVaga = (browser: Browser, perguntas: PerguntaDoOperador[]) => Promise<string>;
const vagaPorSql: PreparaVaga = async (browser, perguntas) => {
  const vaga = novaVaga();
  await operadorPublica(browser, vaga, perguntas);
  return vaga;
};

/**
 * O operador CRIA a vaga pela tela: paciente com servico contratado (SQL monta o cenario) -> foguete -> Rascunho -> passo 1 -> Guardar
 * (a IA gera descricao e perguntas) -> descarta as sugestoes, monta as dele -> Publicar. Tudo numa sessao so, sem recarregar o passo 2.
 */
const operadorCriaEPublica: PreparaVaga = async (browser, perguntas) => {
  const { patientId, addressId } = insertTestPatient({
    status: 'ADMISSION', withAddress: true, hasConsent: true, insuranceInformed: 'OSDE', firstName: 'Paciente', lastName: `Paridade ${Date.now()} QA`,
  });
  pacientes.push(patientId);
  const { serviceId } = seedContractedService(patientId, { addressId: addressId ?? null, withSchedule: true });
  runSQL(`UPDATE patient_contracted_services SET (${RECRUITMENT_SQL_COLUMNS}) = (${RECRUITMENT_SQL_VALUES}) WHERE id = '${serviceId}'`);
  const vaga = await comoOperador(browser, async (page) => {
    const cria = new CriaVagaPeloPasso1Page(page, patientId);
    const id = await cria.clicarFoguete(serviceId);
    vagas.push(id);
    await cria.completarPasso1(id, '$5000');
    const tela = new OperadorTalentumConfigPage(page, id);
    await tela.descartarSugestoes();
    await tela.fill(perguntas);
    await tela.publicar();
    return id;
  });
  confereCopia(vaga, perguntas);
  return vaga;
};

async function cenarioVeredito(
  browser: Browser, page: Page, perguntas: PerguntaDoOperador[], respostas: string[], esperado: Esperado, prepara: PreparaVaga = vagaPorSql,
): Promise<Estado> {
  const vaga = await prepara(browser, perguntas);
  const w = novaPrestadora();
  const s = await prestadoraResponde(page, w, vaga, respostas);

  await expect.poll(() => verdictOf(s.id), { timeout: 60_000 }).toBe(esperado.veredito);
  // A ponte entrega ao monolito a outbox REAL do servico (nao ha Pub/Sub local). 0 eventos onde se esperava veredito = falha.
  expect(await flushOutbox()).toBeGreaterThanOrEqual(1);
  expect(outboxTypes(s.id)).toContain('ANALYZED');

  const wja = wjaOf(w.workerId, vaga);
  await comoOperador(browser, async (admin) => {
    const kanban = new KanbanVagaPage(admin, vaga);
    await kanban.esperarCard(wja, esperado.coluna); // `data-stage` do card = id da coluna (QUALIFIED e IN_DOUBT vivem em COMPLETED)
    await expect(kanban.coluna(esperado.coluna).locator(`[data-testid="kanban-card-${wja}"][data-stage]`)).toHaveCount(1);
    if (esperado.selo === null) await expect(kanban.selo(wja)).toHaveCount(0);
    else await expect(kanban.selo(wja)).toHaveText(esperado.selo);
    if (esperado.motivo === null) await expect(kanban.motivo(wja)).toHaveCount(0);
    else await expect(kanban.motivo(wja)).toHaveText(esperado.motivo);
    await expect(kanban.nota(wja)).toHaveText(esperado.nota);
  });
  return { vaga, w, wja, titulo: tituloDe(vaga) };
}

test.describe('@prescreening paridade 120: operador publica, prestadora responde, Kanban mostra', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(240_000);

  // O Publicar ainda cria o projeto na Talentum (a API do monolito aponta TALENTUM_API_BASE_URL para host.docker.internal:9914): este
  // stub atende a porta e nada sai para a rede. O que esta spec prova e o servico NOSSO, nao a Talentum.
  let talentum: { close: () => Promise<void> };
  test.beforeAll(async () => {
    talentum = await serveTalentumStub(Number(process.env.TALENTUM_STUB_PORT ?? 9914));
    monolithSql(`INSERT INTO webhook_partners (name, display_name, allowed_paths) VALUES ('talentum-e2e', 'talentum-e2e', ARRAY['talentum/prescreening']) ON CONFLICT (display_name) DO NOTHING`);
  });

  test.afterAll(async () => {
    await talentum.close();
    monolithSql(`DELETE FROM webhook_partners WHERE display_name = 'talentum-e2e'`);
    cleanupService(prestadoras, vagas);
    vagas.forEach((v) => cleanupMinimalVacancy(v));
    prestadoras.forEach((w) => cleanupEligibilityWorker(w));
    pacientes.forEach((p) => cleanupPatientDeep(p));
  });

  test('CA-12 QUALIFIED: duas respostas boas (pesos 7 e 3) levam o card a Completado com o selo Calificado', async ({ browser, page }) => {
    qualificada = await cenarioVeredito(
      browser, page,
      PERGUNTAS_QUALIFICA,
      BOA,
      { veredito: 'QUALIFIED', coluna: 'COMPLETED', selo: 'Preselección: Calificado', motivo: null, nota: '8.00' },
    );
  });

  test('CA-12 NOT_QUALIFIED: `no` em pergunta Requerida leva o card a Rechazados', async ({ browser, page }) => {
    // O motivo NA TELA (rejection-badge) e o mesmo rotulo do card Talentum recusado (CA-11 abaixo compara os dois lado a lado).
    recusada = await cenarioVeredito(
      browser, page,
      [{ text: P_EXPERIENCIA, expected: R_EXPERIENCIA, weight: 5, required: true }, { text: P_FINDE, expected: R_FINDE, weight: 5 }],
      [`No tengo experiencia ${MARCA_NO}`, BOA[1]],
      { veredito: 'NOT_QUALIFIED', coluna: 'REJECTED', selo: null, motivo: 'Preselección: No calificado', nota: '4.50' },
    );
  });

  test('CA-12 IN_DOUBT: uma resposta boa e uma ruim (pesos iguais, media 4,5) levam o card a Completado com o selo En duda', async ({ browser, page }) => {
    emDuvida = await cenarioVeredito(
      browser, page,
      [{ text: P_EXPERIENCIA, expected: R_EXPERIENCIA, weight: 5 }, { text: P_FINDE, expected: R_FINDE, weight: 5 }],
      [BOA[0], `No puedo los fines de semana ${MARCA_NO}`],
      { veredito: 'IN_DOUBT', coluna: 'COMPLETED', selo: 'Preselección: En duda', motivo: null, nota: '4.50' },
    );
  });

  test('CA-12 passo 1: a vaga criada pelo operador na tela (foguete, passo 1, IA) recebe o questionario, a prestadora responde e o card vai a Completado', async ({ browser, page }) => {
    const e = await cenarioVeredito(
      browser, page,
      PERGUNTAS_QUALIFICA,
      BOA,
      { veredito: 'QUALIFIED', coluna: 'COMPLETED', selo: 'Preselección: Calificado', motivo: null, nota: '8.00' },
      operadorCriaEPublica,
    );
    // Prova de que a vaga nasceu da TELA: pertence ao paciente semeado, ficou com a descricao que a IA gerou e o salario digitado no passo 1.
    const [[patientId, descricao, salario]] = monolithSql(
      `SELECT patient_id, coalesce(length(talentum_description), 0) > 0, coalesce(salary_text, '') FROM job_postings WHERE id = '${e.vaga}'`,
    );
    expect(pacientes).toContain(patientId);
    expect(descricao, 'a IA do passo 2 gerou a descricao').toBe('t');
    expect(salario).toBe('$5000');
  });

  test('retirada: a prestadora desiste da vaga A ao abrir a B e o card da A vai a Rechazados', async ({ browser, page }) => {
    const perguntas = [{ text: P_EXPERIENCIA, expected: R_EXPERIENCIA, weight: 5 }, { text: P_FINDE, expected: R_FINDE, weight: 5 }];
    const a = novaVaga();
    const b = novaVaga();
    await operadorPublica(browser, a, perguntas);
    await operadorPublica(browser, b, perguntas);
    const w = novaPrestadora();

    await loginAsEmulatorWorker(page, w);
    const chat = new ChatPrestadoraPage(page);
    await chat.abrir(a);
    await chat.responder(BOA[0]);
    await expect(chat.progress()).toHaveText('Pregunta 2 de 2');
    await page.goto(`/vacantes/${b}/prescreening`);
    await expect(page.getByTestId('prescreening-in-progress')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('prescreening-withdraw').click();
    await expect(page).toHaveURL(new RegExp(`/vacantes/${b}/prescreening$`));

    const sa = sessionRows(w.workerId).find((r) => r.jobPostingId === a)!;
    expect(sa.state).toBe('CANCELLED');
    expect(sa.cancelReason).toBe('WORKER_WITHDREW');
    expect(await flushOutbox()).toBeGreaterThanOrEqual(1);
    expect(outboxTypes(sa.id)).toContain('WITHDRAWN');
    expect(encuadreOf(w.workerId, a)).toEqual([{ resultado: 'RECHAZADO', reason: 'WORKER_WITHDREW' }]);

    const wja = wjaOf(w.workerId, a);
    await comoOperador(browser, async (admin) => {
      const kanban = new KanbanVagaPage(admin, a);
      await kanban.esperarCard(wja, 'REJECTED');
      await expect(kanban.coluna('REJECTED').locator(`[data-testid="kanban-card-${wja}"][data-stage]`)).toHaveCount(1);
    });
  });

  test('coluna intermediaria: a prestadora comeca o chat e para na pergunta 2 -> o card vai a Pre Screening com o selo En progreso, igual ao card Talentum IN_PROGRESS', async ({ browser, page, request }) => {
    const vaga = await vagaPorSql(browser, PERGUNTAS_QUALIFICA);
    const w = novaPrestadora();
    await loginAsEmulatorWorker(page, w);
    const chat = new ChatPrestadoraPage(page);
    await chat.abrir(vaga);
    await chat.responder(BOA[0]);
    await expect(chat.progress()).toHaveText('Pregunta 2 de 2');
    const [s] = sessionRows(w.workerId).filter((r) => r.jobPostingId === vaga);
    await expect.poll(() => outboxTypes(s.id), { timeout: 30_000 }).toEqual(['INITIATED', 'IN_PROGRESS']);
    expect(await flushOutbox()).toBeGreaterThanOrEqual(2);

    const wja = wjaOf(w.workerId, vaga);
    const wjaT = await cardTalentum(request, { vaga, titulo: tituloDe(vaga) }, [{ subtype: 'INITIATED' }, { subtype: 'IN_PROGRESS' }]);
    // A mesma etapa no banco (IN_PROGRESS) e, na tela, a mesma coluna (IN_PROGRESS mora em Pre Screening) e o mesmo selo.
    expect(etapaNoBanco(wja)).toBe('IN_PROGRESS');
    expect(etapaNoBanco(wjaT)).toBe('IN_PROGRESS');
    await comoOperador(browser, async (admin) => {
      const kanban = new KanbanVagaPage(admin, vaga);
      await kanban.esperarCard(wjaT, 'PRE_SCREENING');
      await kanban.esperarCard(wja, 'PRE_SCREENING');
      for (const id of [wja, wjaT]) {
        await expect(kanban.coluna('PRE_SCREENING').locator(`[data-testid="kanban-card-${id}"][data-stage]`)).toHaveCount(1);
        await expect(kanban.selo(id)).toHaveText('Preselección: En progreso');
      }
    });
  });

  test('intervalo concluido -> veredito: com o ANALYZED ainda na fila, o card do servico fica em Completado com "Analizando...", igual ao card Talentum PENDING', async ({ browser, page, request }) => {
    const vaga = await vagaPorSql(browser, PERGUNTAS_QUALIFICA);
    const w = novaPrestadora();
    const s = await prestadoraResponde(page, w, vaga, BOA);
    await expect.poll(() => verdictOf(s.id), { timeout: 60_000 }).toBe('QUALIFIED');
    // O servico grava COMPLETED e ANALYZED juntos; no Pub/Sub cada um chega por conta propria. A ponte segura o ANALYZED: o intervalo.
    expect(await flushOutbox(['ANALYZED'])).toBeGreaterThanOrEqual(1);
    const wja = wjaOf(w.workerId, vaga);
    expect(etapaNoBanco(wja)).toBe('COMPLETED');
    const wjaT = await cardTalentum(request, { vaga, titulo: tituloDe(vaga) }, [
      { subtype: 'COMPLETED' }, { subtype: 'ANALYZED', statusLabel: 'PENDING', score: 80 },
    ]);
    await comoOperador(browser, async (admin) => {
      const kanban = new KanbanVagaPage(admin, vaga);
      await kanban.esperarCard(wjaT, 'COMPLETED');
      await kanban.esperarCard(wja, 'COMPLETED');
      await expect(kanban.selo(wjaT)).toHaveText('Preselección: Analizando...');
      await expect(kanban.selo(wja)).toHaveText('Preselección: Analizando...');
    });

    // Chega o veredito: o card do servico troca o selo, sem mudar de coluna.
    expect(await flushOutbox()).toBeGreaterThanOrEqual(1);
    expect(outboxTypes(s.id)).toContain('ANALYZED');
    await comoOperador(browser, async (admin) => {
      const kanban = new KanbanVagaPage(admin, vaga);
      await kanban.esperarCard(wja, 'COMPLETED');
      await expect(kanban.selo(wja)).toHaveText('Preselección: Calificado');
    });
  });

  test('CA-11 selo e motivo: o card Talentum (webhook de teste) mostra o mesmo que o card do servico em QUALIFIED, IN_DOUBT e NOT_QUALIFIED', async ({ browser, request }) => {
    const casos = [
      { nome: 'QUALIFIED', e: qualificada, coluna: 'COMPLETED', selo: 'Preselección: Calificado', motivo: null },
      { nome: 'IN_DOUBT', e: emDuvida, coluna: 'COMPLETED', selo: 'Preselección: En duda', motivo: null },
      { nome: 'NOT_QUALIFIED', e: recusada, coluna: 'REJECTED', selo: null, motivo: 'Preselección: No calificado' },
    ] as const;
    for (const c of casos) {
      expect(c.e, `o cenario ${c.nome} precisa ter rodado antes (serial)`).toBeDefined();
      const servico = c.e!;
      const wjaT = await cardTalentum(request, servico, [{ subtype: 'ANALYZED', statusLabel: c.nome, score: 80 }]);
      await comoOperador(browser, async (admin) => {
        const kanban = new KanbanVagaPage(admin, servico.vaga);
        await kanban.esperarCard(wjaT, c.coluna);
        await kanban.esperarCard(servico.wja, c.coluna);
        for (const id of [servico.wja, wjaT]) {
          if (c.selo === null) await expect(kanban.selo(id), `${c.nome}: card ${id} sem selo`).toHaveCount(0);
          else await expect(kanban.selo(id), `${c.nome}: selo do card ${id}`).toHaveText(c.selo);
          if (c.motivo === null) await expect(kanban.motivo(id), `${c.nome}: card ${id} sem motivo`).toHaveCount(0);
          else await expect(kanban.motivo(id), `${c.nome}: motivo do card ${id}`).toHaveText(c.motivo);
        }
      });
    }
  });
});
