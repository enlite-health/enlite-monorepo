/**
 * prescreening-consequencias-staff.regression.ts — o que a OPERADORA vê no Kanban da vaga enquanto a prestadora
 * faz a entrevista de pré-seleção (prescreening). Cada estado vira um print anexado ao relatório e salvo em disco
 * (`test-results/prescreening-consequencias/`).
 *
 * A prestadora é SIMULADA (API do serviço, pelo caminho do site: BFF do painel); a operadora é o admin e2e no
 * navegador. Estados provados, na ordem em que a operadora os vê:
 *   01 card em PRE_SCREENING, selo "Pre Screening"          (INITIATED: a prestadora abriu a sessão)
 *   02 selo "En progreso" (a tela mantém o card na coluna Pre Screening) (1ª resposta)
 *   03 selo "Analizando..." (só se der tempo de pegar)       (última resposta; veredito ainda não chegou)
 *   04 veredito: selo/rechazo + coluna coerentes             (QUALIFIED|IN_DOUBT → COMPLETED; NOT_QUALIFIED → REJECTED)
 *   05 modal "Ver respuestas" com as 2 perguntas             (frases sintéticas; nenhum texto de pessoa)
 *   06 desistência: 2ª prestadora abre outra vaga desistindo → card em REJECTED, "Abandonó la postulación"
 *
 * ── SEGURANÇA, medida e não suposta ──────────────────────────────────────────────────────────────────────────────
 * Os eventos do serviço abrem a régua R03 (INITIATED) e R04 (veredito), com WhatsApp + e-mail. Quem impede a saída:
 *   · prestadora `is_test` marcada ANTES de qualquer sessão (PATCH test-flag, relido por GET: asserção abaixo);
 *   · `FireStepUseCase` → `canReceive` devolve IS_TEST em produção e o passo vira SKIPPED, sem linha na outbox;
 *   · `OutboxProcessor` marca `suppressed` (sem SID) qualquer linha de worker is_test que chegue lá.
 * E-mails das prestadoras usam o domínio `enlite.import` (não entregável). Este spec não chama Twilio nem SendGrid.
 *
 * ── O QUE NÃO PROVA ──────────────────────────────────────────────────────────────────────────────────────────────
 * O veredito vem do MODELO real (não é determinístico): o spec aceita os 3 e confere que selo e coluna batem com o
 * que veio. Não prova a qualidade do veredito. Não exerce o app Android (mobile-bff exige App Check).
 *
 * ── TEARDOWN ─────────────────────────────────────────────────────────────────────────────────────────────────────
 * Vagas e workers nascem por `createVacancy`/`initWorker` (ledger); o afterAll apaga por id e PROVA o 404
 * (`cleanupPrescreeningFixtures`) e apaga/confere as contas Firebase. O globalTeardown confere o resto.
 */
import { test, expect, type APIRequestContext, type Browser, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { newAdminApiContext } from '../src/support/adminApi';
import { signUpWorker, newWorkerApiContext, deleteWorkerAuthAccount } from '../src/support/workerApi';
import { uniqueArMobile, completeCaregiverRegistration } from '../src/support/workerRegistration';
import { createVacancy, initWorker } from '../src/support/trackedCreate';
import { getTestPatient } from '../src/support/testPatient';
import { cleanupPrescreeningFixtures } from '../src/support/prescreeningCleanup';
import { loadTestQuestionnaire } from '../src/support/prescreeningQuestionnaire';
import { openPrescreeningClient, type PrescreeningClient, type SessionView } from '../src/support/prescreeningSession';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_AUTH_FILE = path.join(__dirname, '..', '.auth', 'admin.json');
const PRINT_DIR = path.join(__dirname, '..', 'test-results', 'prescreening-consequencias');

const STAMP = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const PASSWORD = 'E2ePrescCons!2026';
// Frases sintéticas fixas, no mesmo molde do prescreening-chat.regression.ts. Nenhum dado de pessoa.
const ANSWERS = ['Sí, tengo experiencia previa en el rol.', 'Sí, puedo trabajar sábados y domingos.'];

// Textos do painel em espanhol (es.json: admin.kanban.talentumStatus / rejectionLabels).
const SELO = {
  PRE_SCREENING: 'Preselección: Pre Screening',
  IN_PROGRESS: 'Preselección: En progreso',
  PENDING: 'Preselección: Analizando...',
  QUALIFIED: 'Preselección: Calificado',
  IN_DOUBT: 'Preselección: En duda',
  NOT_QUALIFIED: 'Preselección: No calificado',
} as const;
const ABANDONO = 'Abandonó la postulación';

type Veredito = 'QUALIFIED' | 'IN_DOUBT' | 'NOT_QUALIFIED';
// Oráculo INDEPENDENTE do código (o pedido): aprovado/em dúvida → Completado; não qualificado → Rechazados.
const COLUNA_DO_VEREDITO: Record<Veredito, string> = { QUALIFIED: 'COMPLETED', IN_DOUBT: 'COMPLETED', NOT_QUALIFIED: 'REJECTED' };

interface FunnelCard {
  id: string;
  workerId: string | null;
  internalStage: string | null;
  talentumStatus: string | null;
  rejectionReasonCategory: string | null;
}
interface Prestadora { workerId: string; idToken: string; bff?: PrescreeningClient; workerCtx: APIRequestContext }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test.describe.configure({ retries: 0 }); // escreve em prd e chama o modelo real: repetir duplica fixture e custo

test.describe.serial('Pré-seleção — o que a operadora vê no Kanban da vaga', () => {
  let adminCtx: APIRequestContext | undefined;
  const prestadoras: Prestadora[] = [];
  const vagas: string[] = [];

  test.afterAll(async () => {
    // Cada passo roda mesmo se o anterior lançar; a falha de limpeza LANÇA (nunca engole).
    const erros: string[] = [];
    const tenta = async (nome: string, fn: () => Promise<unknown>) => {
      try { await fn(); } catch (e) { erros.push(`${nome}: ${(e as Error).message}`); }
    };
    for (const p of prestadoras) await tenta('bff', async () => p.bff?.dispose());
    const api = adminCtx ?? (await newAdminApiContext());
    // par (worker i, vaga i): a 1ª vaga leva a 1ª prestadora; a 2ª vaga (B) leva a 2ª
    for (let i = 0; i < Math.max(prestadoras.length, vagas.length); i++) {
      await tenta(`cleanup#${i}`, () => cleanupPrescreeningFixtures(api, { workerId: prestadoras[i]?.workerId, vacancyId: vagas[i] }));
    }
    for (const p of prestadoras) await tenta('firebase', () => deleteWorkerAuthAccount(p.idToken));
    for (const p of prestadoras) await tenta('workerCtx', () => p.workerCtx.dispose());
    await tenta('adminCtx', async () => adminCtx?.dispose());
    if (erros.length) throw new Error(`LIMPEZA FALHOU: ${erros.join(' | ')}`);
  });

  // ── fixtures ──────────────────────────────────────────────────────────────────────────────────────────────────
  async function novaVaga(): Promise<string> {
    const patient = getTestPatient();
    const res = await createVacancy(adminCtx!, {
      case_number: patient.caseNumber ?? 0,
      patient_id: patient.id,
      is_test: true,
      is_draft: false, // só vale com is_test=true; não passa pelo Talentum
      required_professions: ['CAREGIVER'],
      worker_attributes: `E2E-PRESC-CONS-${STAMP}`,
      age_range_min: 25,
      age_range_max: 60,
      providers_needed: '1',
    });
    expect(res.status(), 'POST /api/admin/vacancies cria a vaga is_test (201)').toBe(201);
    const body = (await res.json()) as { data: { id: string; is_test: boolean } };
    expect(body.data.is_test, 'a vaga persistiu como is_test=true').toBe(true);
    vagas.push(body.data.id);
    await loadTestQuestionnaire(adminCtx!, body.data.id); // Publicar: 2 perguntas sintéticas
    return body.data.id;
  }

  /** Prestadora completa e `is_test` — marcada ANTES de qualquer sessão (a régua abre no INITIATED). */
  async function novaPrestadora(sufixo: string, apta = false): Promise<Prestadora> {
    const email = `e2e-presc-cons-${STAMP}-${sufixo}@enlite.import`;
    const { idToken, localId } = await signUpWorker(email, PASSWORD);
    const workerCtx = await newWorkerApiContext(idToken);
    const p: Prestadora = { workerId: '', idToken, workerCtx };
    prestadoras.push(p); // registrada já: o afterAll apaga a conta Firebase mesmo se o init falhar
    const init = await initWorker(workerCtx, { authUid: localId, email, lgpdOptIn: true, country: 'AR' });
    expect(init.status(), 'POST /api/workers/init cria o worker (201)').toBe(201);
    p.workerId = ((await init.json()) as { data: { worker: { id: string } } }).data.worker.id;

    // POLL, não PATCH direto: logo após o init a réplica ainda não vê o worker e prd devolve 500 (kanban-staff.regression.ts).
    await expect
      .poll(async () => (await adminCtx!.patch(`/api/admin/workers/${p.workerId}/test-flag`, { data: { isTest: true } })).status(), {
        timeout: 60_000, intervals: [1_000, 2_000, 5_000],
        message: 'PATCH test-flag nunca aceitou a marca is_test — sem ela o worker sai da rede do cleanup e da guarda da régua',
      })
      .toBe(200);
    await completeCaregiverRegistration(workerCtx, uniqueArMobile());
    if (apta) {
      // Sem documentos VALIDADOS a prestadora não é "apta" e o veredito positivo cai em BLOQUEADOS, não em COMPLETADO
      // (spec 067: `kanbanColumn` + `fn_worker_is_apto`). A operadora valida os 2 documentos obrigatórios do cuidador.
      for (const doc of ['identity_document', 'criminal_record']) {
        const v = await adminCtx!.post(`/api/admin/workers/${p.workerId}/documents/${doc}/validate`);
        expect(v.status(), `a operadora valida ${doc} (200)`).toBe(200);
      }
    }

    // PROVA da guarda: relido pelo caminho do admin, não pela resposta do PATCH.
    const lido = await adminCtx!.get(`/api/admin/workers/${p.workerId}`);
    expect(lido.status(), 'GET /api/admin/workers/:id responde 200').toBe(200);
    expect(((await lido.json()) as { data: { isTest: boolean } }).data.isTest, 'a prestadora está is_test=true (guarda de envio)').toBe(true);
    p.bff = await openPrescreeningClient(idToken);
    return p;
  }

  // ── leitura do funil (fonte independente do DOM) ──────────────────────────────────────────────────────────────
  async function lerCard(vagaId: string, workerId: string): Promise<{ card: FunnelCard; coluna: string } | null> {
    const res = await adminCtx!.get(`/api/admin/vacancies/${vagaId}/funnel`);
    expect(res.status(), 'GET /vacancies/:id/funnel responde 200').toBe(200);
    const stages = ((await res.json()) as { data: { stages: Record<string, FunnelCard[]> } }).data.stages;
    for (const [coluna, cards] of Object.entries(stages)) {
      const card = cards.find((c) => c.workerId === workerId);
      if (card) return { card, coluna };
    }
    return null;
  }

  async function esperarCard(vagaId: string, workerId: string, quando: (r: { card: FunnelCard; coluna: string }) => boolean, msg: string, timeout = 90_000) {
    let ultimo: { card: FunnelCard; coluna: string } | null = null;
    await expect
      .poll(async () => { ultimo = await lerCard(vagaId, workerId); return ultimo !== null && quando(ultimo); }, { timeout, intervals: [1_000, 2_000, 3_000], message: msg })
      .toBe(true);
    return ultimo!;
  }

  // ── operadora no navegador ────────────────────────────────────────────────────────────────────────────────────
  async function abrirKanban(browser: Browser, vagaId: string) {
    const ctx = await browser.newContext({ storageState: ADMIN_AUTH_FILE, locale: 'es-AR', viewport: { width: 2560, height: 1000 } }); // largo: as 9 colunas do quadro cabem no print
    const page = await ctx.newPage();
    return { page, ctx, vagaId };
  }
  /** A operadora (re)abre a ficha da vaga e fica na visão Kanban; espera o card aparecer. */
  async function verKanban(page: Page, vagaId: string, cardId: string) {
    await page.goto(`/admin/vacancies/${vagaId}`);
    const alternador = page.getByRole('button', { name: 'Kanban' });
    await expect(alternador, 'a ficha da vaga oferece a visão Kanban').toBeVisible({ timeout: 30_000 });
    await alternador.click();
    const card = page.getByTestId(`kanban-card-${cardId}`);
    await expect(card, 'o card da prestadora aparece no Kanban').toBeVisible({ timeout: 30_000 });
    await card.scrollIntoViewIfNeeded();
    return card;
  }
  async function print(page: Page, testInfo: TestInfo, nome: string): Promise<string> {
    fs.mkdirSync(PRINT_DIR, { recursive: true });
    const file = path.join(PRINT_DIR, `${nome}.png`);
    await page.screenshot({ path: file });
    await testInfo.attach(nome, { path: file, contentType: 'image/png' });
    return file;
  }
  // O funil da API separa IN_PROGRESS; a TELA a dobra em Pre Screening (`VACANCY_FUNNEL_COLUMNS`:
  // PRE_SCREENING.sources = ['PRE_SCREENING','IN_PROGRESS']). O card de "En progreso" fica na coluna Pre Screening.
  const colunaNaTela = (colunaDaApi: string) => (colunaDaApi === 'IN_PROGRESS' ? 'PRE_SCREENING' : colunaDaApi);
  const naColuna = (page: Page, colunaDaApi: string, cardId: string) =>
    page.getByTestId(`kanban-column-${colunaNaTela(colunaDaApi)}`).getByTestId(`kanban-card-${cardId}`);

  /** Uma pergunta por vez, como o chat: devolve a visão depois da resposta. */
  async function responder(p: Prestadora, view: SessionView, texto: string): Promise<SessionView> {
    const pergunta = view.nextQuestion ?? view.activeQuestion;
    expect(pergunta, 'a sessão tem uma pergunta ativa para responder').not.toBeNull();
    return p.bff!.answer(view.sessionId, pergunta!.id, texto);
  }

  test('[@route:POST /api/admin/vacancies @depth:happy] da abertura da sessão ao veredito, e a desistência — como a operadora vê', async ({ browser }, testInfo) => {
    test.setTimeout(600_000);
    test.skip(!process.env.E2E_ADMIN_EMAIL || !process.env.FIREBASE_API_KEY, 'requer E2E_ADMIN_EMAIL + FIREBASE_API_KEY (writes autenticados em prod)');
    adminCtx = await newAdminApiContext();

    // ── 1. fixtures: vaga A (2 perguntas) + prestadora 1 (is_test, completa) ──────────────────────────────────────
    const vagaA = await novaVaga();
    const p1 = await novaPrestadora('a', true);
    fs.mkdirSync(PRINT_DIR, { recursive: true });
    // só ids de fixture sintética: serve para conferir o efeito (ex.: régua) ENQUANTO o spec roda, antes do teardown
    const idsFile = path.join(PRINT_DIR, 'ids.json');
    fs.writeFileSync(idsFile, JSON.stringify({ vagaA, workers: [p1.workerId] }));
    testInfo.annotations.push({ type: 'evidência', description: `vaga A ${vagaA} is_test=true; prestadora 1 ${p1.workerId} is_test=true (relida pelo admin)` });

    // ── 2. prestadora abre a sessão → INITIATED ──────────────────────────────────────────────────────────────────
    const aberta = await p1.bff!.start(vagaA);
    expect(aberta.status, `POST /v1/sessions abre a sessão (HTTP ${aberta.status}, code=${aberta.code})`).toBeLessThan(300);
    expect(aberta.view.state, 'a sessão nasce INITIATED').toBe('INITIATED');
    expect(aberta.view.noticeRequired, 'antes da 1ª pergunta há o aviso de avaliação automática').toBe(true);
    let view = await p1.bff!.acceptNotice(aberta.view.sessionId, aberta.view.noticeVersion!);
    expect(view.noticeRequired, 'depois do aceite o aviso some').toBe(false);

    const inicial = await esperarCard(vagaA, p1.workerId, (r) => r.card.internalStage === 'PRE_SCREENING', 'o INITIATED nunca virou card em PRE_SCREENING');
    expect(inicial.coluna, 'o card nasce na coluna PRE_SCREENING').toBe('PRE_SCREENING');
    const cardId = inicial.card.id;

    const op = await abrirKanban(browser, vagaA);
    try {
      let card = await verKanban(op.page, vagaA, cardId);
      await expect(naColuna(op.page, 'PRE_SCREENING', cardId), 'o card está na coluna Pre Screening').toBeVisible();
      await expect(card.getByTestId('talentum-badge'), 'selo de pré-seleção visível').toHaveText(SELO.PRE_SCREENING);
      await print(op.page, testInfo, '01-card-pre-screening');

      // ── 3. 1ª resposta → IN_PROGRESS ────────────────────────────────────────────────────────────────────────────
      view = await responder(p1, view, ANSWERS[0]!);
      expect(view.state, 'depois da 1ª resposta a sessão está IN_PROGRESS').toBe('IN_PROGRESS');
      expect(view.answered, '1 de 2 respondida').toBe(1);
      const andando = await esperarCard(vagaA, p1.workerId, (r) => r.card.internalStage === 'IN_PROGRESS', 'a 1ª resposta nunca moveu o card para IN_PROGRESS');
      card = await verKanban(op.page, vagaA, cardId);
      await expect(naColuna(op.page, andando.coluna, cardId), `o card está na coluna ${andando.coluna}`).toBeVisible();
      await expect(card.getByTestId('talentum-badge'), 'selo "En progreso"').toHaveText(SELO.IN_PROGRESS);
      await print(op.page, testInfo, '02-em-progresso');

      // ── 4. 2ª resposta (fim) → Analizando... → veredito do modelo ───────────────────────────────────────────────
      view = await responder(p1, view, ANSWERS[1]!);
      expect(view.state, 'depois da 2ª resposta a sessão está COMPLETED').toBe('COMPLETED');
      expect(view.answered, '2 de 2 respondidas').toBe(2);

      const vereditoDe = (r: { card: FunnelCard } | null): Veredito | null => {
        if (!r) return null;
        if (r.card.internalStage === 'QUALIFIED' || r.card.internalStage === 'IN_DOUBT') return r.card.internalStage;
        return r.card.internalStage === 'REJECTED' && r.card.rejectionReasonCategory === 'TALENTUM_NOT_QUALIFIED' ? 'NOT_QUALIFIED' : null;
      };
      let veredito: Veredito | null = null;
      let pegouAnalizando = false;
      let final: { card: FunnelCard; coluna: string } | null = null;
      const limite = Date.now() + 90_000;
      while (Date.now() < limite && !veredito) {
        final = await lerCard(vagaA, p1.workerId);
        veredito = vereditoDe(final);
        if (!veredito && final?.card.talentumStatus === 'PENDING' && !pegouAnalizando) {
          pegouAnalizando = true;
          card = await verKanban(op.page, vagaA, cardId);
          if ((await card.getByTestId('talentum-badge').textContent().catch(() => null)) === SELO.PENDING) await print(op.page, testInfo, '03-analizando');
          else pegouAnalizando = false; // o veredito chegou durante o reload: sem print 03
        }
        if (!veredito) await sleep(250); // curto: o "Analizando..." dura poucos segundos e só dá para fotografar se o poll for rápido
      }
      expect(veredito, 'o modelo devolveu um dos 3 vereditos em 90 s (selo nunca saiu de "Analizando...")').not.toBeNull();
      expect(Object.keys(COLUNA_DO_VEREDITO), 'o veredito é um dos três').toContain(veredito);
      expect(final!.coluna, `veredito ${veredito}: coluna do funil bate com o veredito`).toBe(COLUNA_DO_VEREDITO[veredito!]);
      testInfo.annotations.push({ type: 'evidência', description: `veredito do modelo: ${veredito} → coluna ${final!.coluna}; "Analizando..." capturado: ${pegouAnalizando}` });

      card = await verKanban(op.page, vagaA, cardId);
      await expect(naColuna(op.page, COLUNA_DO_VEREDITO[veredito!], cardId), `o card está na coluna ${COLUNA_DO_VEREDITO[veredito!]}`).toBeVisible();
      if (veredito === 'NOT_QUALIFIED') {
        // REJECTED não tem selo de pré-seleção: o veredito aparece no motivo da recusa.
        await expect(card.getByTestId('rejection-badge'), 'recusa "Preselección: No calificado"').toHaveText(SELO.NOT_QUALIFIED);
      } else {
        await expect(card.getByTestId('talentum-badge'), `selo do veredito ${veredito}`).toHaveText(SELO[veredito!]);
      }
      await print(op.page, testInfo, '04-veredito');

      // ── 5. respostas ────────────────────────────────────────────────────────────────────────────────────────────
      await card.getByTestId('answers-button').click();
      const modal = op.page.getByTestId('answers-modal');
      await expect(modal, 'o modal de respostas abriu').toBeVisible();
      await expect(modal.getByTestId(/^answers-q-\d+$/), 'o modal lista as 2 perguntas').toHaveCount(2, { timeout: 30_000 });
      await print(op.page, testInfo, '05-respostas');
      await modal.getByTestId('answers-close').click();
      await expect(modal, 'o modal fechou').toBeHidden();
    } finally {
      await op.ctx.close();
    }

    // ── 6. desistência: 2ª prestadora abre outra vaga desistindo da sessão aberta ─────────────────────────────────
    const vagaB = await novaVaga();
    const p2 = await novaPrestadora('b');
    fs.writeFileSync(idsFile, JSON.stringify({ vagaA, vagaB, workers: [p1.workerId, p2.workerId] }));
    const sessaoA = await p2.bff!.start(vagaA);
    expect(sessaoA.status, `prestadora 2 abre a sessão na vaga A (HTTP ${sessaoA.status}, code=${sessaoA.code})`).toBeLessThan(300);
    expect(sessaoA.view.state, 'sessão A nasce INITIATED').toBe('INITIATED');
    const cardA = await esperarCard(vagaA, p2.workerId, (r) => r.card.internalStage === 'PRE_SCREENING', 'a sessão A nunca virou card em PRE_SCREENING');

    const semDesistir = await p2.bff!.start(vagaB);
    expect(semDesistir.status, 'abrir a vaga B sem desistir da A é barrado (409 SESSION_IN_PROGRESS)').toBe(409);
    const desistindo = await p2.bff!.start(vagaB, sessaoA.view.sessionId);
    expect(desistindo.status, `abrir a vaga B desistindo da A (HTTP ${desistindo.status}, code=${desistindo.code})`).toBeLessThan(300);
    expect(desistindo.view.sessionId, 'a sessão da vaga B é outra').not.toBe(sessaoA.view.sessionId);
    expect(desistindo.view.state, 'a sessão da vaga B nasce INITIATED').toBe('INITIATED');

    const abandonado = await esperarCard(vagaA, p2.workerId, (r) => r.card.internalStage === 'REJECTED', 'a desistência nunca levou o card A para REJECTED');
    expect(abandonado.card.rejectionReasonCategory, 'motivo da recusa: WORKER_WITHDREW').toBe('WORKER_WITHDREW');
    expect(abandonado.coluna, 'o card A está na coluna REJECTED').toBe('REJECTED');
    const op2 = await abrirKanban(browser, vagaA);
    try {
      const card = await verKanban(op2.page, vagaA, cardA.card.id);
      await expect(naColuna(op2.page, 'REJECTED', cardA.card.id), 'o card desistente está na coluna REJECTED').toBeVisible();
      await expect(card.getByTestId('rejection-badge'), 'recusa "Abandonó la postulación"').toHaveText(ABANDONO);
      // Withdrawing stamps the trail as `worker_self:` (transition to REJECTED): that is not a spontaneous application.
      await expect(card.getByTestId('self-applied-badge'), 'a withdrawal does not light "Se postuló sola"').toHaveCount(0);
      await print(op2.page, testInfo, '06-abandono');
    } finally {
      await op2.ctx.close();
    }
  });
});
