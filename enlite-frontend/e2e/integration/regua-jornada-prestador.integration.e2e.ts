/**
 * regua-jornada-prestador.integration.e2e.ts @integration — spec 123 T075 (E112, CA-6)
 *
 * UMA prestadora INVENTADA percorre a jornada pela TELA no stack real (`regua123`: Vite + API + Postgres, USE_MOCK_AUTH=true):
 * vê a vaga → entra (login) → clica Postularse → completa o cadastro nas telas do perfil. Depois de cada ação o teste LÊ DO BANCO o que
 * a régua gerou. Nenhuma /api/** é interceptada ou simulada neste arquivo (o helper de login só troca o token do Firebase e deixa TODA /api/** passar para a API real).
 *
 * O QUE É TELA E O QUE NÃO É (medido nesta task, nada escondido):
 *   TELA  — vaga pública, login, "Postularse" (navega ao chat), cadastro completo (dados gerais, endereço, disponibilidade, documentos).
 *   NÃO   — (1) o chat de pré-screening: o stack `regua123` só tem o STUB do prescreening-service (carga do questionário) e não tem o
 *           BFF/serviço/emulador de login que o chat exige; a tela mostra "No pudimos cargar las preguntas" (print no vídeo). O fim do
 *           pré-screening entra como o evento COMPLETED que o serviço publicaria (rota interna, a mesma da T049), não como clique.
 *           (2) o Pub/Sub é só log em NODE_ENV=test: cada `domain_events` pendente é ENTREGUE à API em `/api/internal/events/process`,
 *           o que o push do Pub/Sub faria. (3) a candidatura que EMITE `application.created` entra pela rota `track-channel` (a do portal
 *           antigo/Luz) com o cadastro já completo — a tela atual não a chama (LACUNA L1, abaixo).
 *
 * LACUNAS MEDIDAS (travadas aqui com o valor de HOJE; quando forem consertadas a asserção marcada [LACUNA] fica vermelha e vira o comportamento certo):
 *   L1  "Postularse" na tela (spec 118: navega ao chat, sem track-channel) NÃO grava candidatura nem emite `application.created`: a R02/R03 não abre.
 *   L2  `worker.registration_completed` não tem consumidor na régua (mesma lacuna E049 de regua-r02r03-ramos.e2e.test.ts).
 *
 * Side-effects: ZERO mensagem real. Passos ficam SCHEDULED (Cloud Tasks é log; nada dispara); a Twilio/SendGrid do stack não têm destino.
 * Conferido no fim: `messaging_outbox WHERE status='sent'` = 0. Massa SINTÉTICA, sem PII.
 *
 * Como rodar (de enlite-frontend/): stack `docker compose -f docker-compose.yml -f docker-compose.test.yml -f docker-compose.regua123-ports.yml -p regua123
 * up -d --build postgres api` (em worker-functions/) e o Vite do CI em :5179 (mesmo comando do cabeçalho de regua-sinais.integration.e2e.ts); depois,
 * SEM exportar nada (e2e/helpers/regua123-stack-env.ts põe os 3 defaults do stack regua123 quando as três estão vazias):
 *     npx playwright test --project=integration e2e/integration/regua-jornada-prestador.integration.e2e.ts
 * ou, explícito (qualquer uma exportada desliga os defaults; a trava abaixo exige as três):
 *   E2E_PG_CONTAINER=regua123-postgres E2E_BACKEND_URL=http://localhost:8089 PW_BASE_URL=http://localhost:5179 \
 *   ABAC_TEST_DB_URL='postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e' \
 *     npx playwright test --project=integration e2e/integration/regua-jornada-prestador.integration.e2e.ts
 */
import '../helpers/regua123-stack-env'; // PRIMEIRO: define os defaults do stack regua123 quando nenhuma das 3 variáveis foi exportada
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { cleanupMinimalVacancy, cleanupWorkerByAuthUid, insertMinimalVacancy, resolveWorkerIdByAuthUid } from '../helpers/eligibility-worker-helper';
import { loginNewWorker } from '../helpers/worker-realreg-auth-helper';
import { buildMockToken } from '../helpers/worker-auth-helper';
import { installGoogleMapsFake } from '../helpers/google-maps-fake';
import { fillAvailability, fillGeneralInfo, fillServiceAddress, uploadRequiredDocs } from '../helpers/worker-registration-ui-helper';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { safeSql, scalar } from '../helpers/abac-stack-helper';

const API = process.env.E2E_BACKEND_URL ?? '';
const SECRET = process.env.INTERNAL_TOKEN_SECRET ?? 'test-secret-for-e2e-only';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const sql = (q: string) => runSQL(q).split('\n')[0];
const lines = (q: string) => runSQL(q).split('\n').filter(Boolean);

/** Entrega à API os `domain_events` pendentes do worker (o que o push do Pub/Sub faria). Devolve quantos entregou. */
async function entregarEventos(request: APIRequestContext, workerId: string, evento: string): Promise<number> {
  const ids = lines(
    `SELECT id FROM domain_events WHERE status = 'pending' AND event = '${evento}' AND payload->>'workerId' = '${workerId}' ORDER BY created_at`,
  );
  for (const id of ids) {
    const res = await request.post(`${API}/api/internal/events/process`, { headers: { 'X-Internal-Secret': SECRET }, data: { message: { data: b64({ eventId: id }) } } });
    expect([200, 204], `entrega de ${evento}`).toContain(res.status());
  }
  return ids.length;
}

const instancias = (workerId: string, regua: string) =>
  lines(`SELECT id || '|' || coalesce(end_reason, 'ABERTA') FROM regua_instances WHERE worker_id = '${workerId}' AND regua = '${regua}' ORDER BY started_at`).map((l) => {
    const [id, fim] = l.split('|');
    return { id, fim };
  });
const passos = (instanceId: string) =>
  lines(`SELECT step_code || ':' || medium || ':' || status FROM regua_steps WHERE instance_id = '${instanceId}' ORDER BY step_code, medium`);
const contaInstancias = (workerId: string) => Number(sql(`SELECT count(*) FROM regua_instances WHERE worker_id = '${workerId}'`));

async function clicarPostularse(page: Page, vacancyId: string): Promise<void> {
  await page.goto(`/vacantes/${vacancyId}`, { waitUntil: 'networkidle', timeout: 30_000 });
  const botao = page.getByRole('button', { name: /Postularse/i });
  await expect(botao).toBeVisible({ timeout: 15_000 });
  await botao.click();
  await expect(page).toHaveURL(new RegExp(`/vacantes/${vacancyId}/prescreening$`), { timeout: 15_000 });
}

// Vídeo ligado (CA-6): a prova da jornada fica na pasta de resultados.
test.use({ video: 'on' });

test('@integration prestadora pela tela: vê a vaga, entra, clica Postularse e completa o cadastro; a régua gera o que se mede no banco (R03 → OK → R04)', async ({ page, request }) => {
  test.setTimeout(240_000);
  // Trava ANTES de qualquer SQL: o docker exec e o psql do host têm de cair no MESMO Postgres, e ele tem de ser o do stack.
  if (!API || !process.env.E2E_PG_CONTAINER || !process.env.ABAC_TEST_DB_URL) {
    throw new Error('Defina E2E_PG_CONTAINER, E2E_BACKEND_URL e ABAC_TEST_DB_URL (ver cabeçalho): os defaults apontam para outro banco.');
  }
  expect(scalar('SELECT current_database()')).toBe('enlite_e2e');
  const SYS = 'SELECT system_identifier FROM pg_control_system()';
  expect(scalar(SYS), 'docker exec e psql do host devem cair no mesmo Postgres').toBe(sql(SYS));

  const RUN = Date.now().toString(36);
  const authUid = `e2e-regua123-jornada-${RUN}`;
  const sessionId = crypto.randomUUID();
  const vacancyId = insertMinimalVacancy({ includeInPublicListing: true });
  let workerId = '';
  await installGoogleMapsFake(page);
  try {
    // ── 1. VÊ A VAGA (sem login): a página pública mostra a vaga e o botão ───────────────────────────────────────────
    await page.goto(`/vacantes/${vacancyId}`, { waitUntil: 'networkidle', timeout: 30_000 });
    await expect(page.getByText(/CASO \d+ Test/).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: /Postularse/i })).toBeVisible();

    // ── 2. ENTRA (login pela tela) → ficha nasce INCOMPLETE_REGISTER; a régua ainda não tem nada dela ─────────────────
    await loginNewWorker(page, authUid, `${authUid}@test.local`);
    workerId = resolveWorkerIdByAuthUid(authUid) ?? '';
    expect(workerId).not.toBe('');
    expect(sql(`SELECT status FROM workers WHERE id = '${workerId}'`)).toBe('INCOMPLETE_REGISTER');
    expect(contaInstancias(workerId), 'controle: sem instância antes de agir').toBe(0);

    // ── 3. POSTULARSE pela tela: leva ao chat (spec 118). [LACUNA L1] não grava candidatura nem emite application.created ──
    await clicarPostularse(page, vacancyId);
    expect(sql(`SELECT count(*) FROM domain_events WHERE event = 'application.created' AND payload->>'workerId' = '${workerId}'`), '[LACUNA L1] a tela não emite application.created').toBe('0');
    expect(sql(`SELECT count(*) FROM worker_job_applications WHERE worker_id = '${workerId}'`), '[LACUNA L1] a tela não grava candidatura').toBe('0');
    expect(contaInstancias(workerId), '[LACUNA L1] nenhuma régua abre pela tela').toBe(0);

    // ── 4. COMPLETA O CADASTRO pelas telas do perfil → REGISTERED e worker.registration_completed enfileirado ─────────
    await fillGeneralInfo(page, 'AT');
    await fillServiceAddress(page);
    await fillAvailability(page);
    await uploadRequiredDocs(page, 'AT');
    await expect.poll(() => sql(`SELECT status FROM workers WHERE id = '${workerId}'`), { timeout: 30_000 }).toBe('REGISTERED');
    expect(await entregarEventos(request, workerId, 'worker.registration_completed'), 'o evento do cadastro completo foi entregue').toBe(1);
    expect(contaInstancias(workerId), '[LACUNA L2] registration_completed não abre régua (sem consumidor)').toBe(0);

    // ── 5. CANDIDATURA que emite application.created (rota do portal/Luz; cadastro completo) → R03 abre com o P0 ───────
    const apply = await request.post(`${API}/api/worker-applications/track-channel`, {
      headers: { Authorization: `Bearer ${buildMockToken(authUid, `${authUid}@test.local`)}` },
      data: { jobPostingId: vacancyId, channel: 'site' },
    });
    expect(apply.status(), 'candidatura do cadastro completo é aceita').toBe(200);
    expect(await entregarEventos(request, workerId, 'application.created'), 'application.created da candidatura foi entregue').toBe(1);
    const r03 = instancias(workerId, 'R03_PRESCREENING');
    expect(r03, 'R03 da vaga aberta pela candidatura (R02 não: o cadastro está completo)').toHaveLength(1);
    expect(r03[0].fim).toBe('ABERTA');
    expect(instancias(workerId, 'R02_PENDING_PROFILE')).toHaveLength(0);
    const passosR03 = passos(r03[0].id);
    expect(passosR03.length, 'a R03 agendou passos').toBeGreaterThan(0);
    expect(passosR03.every((p) => p.endsWith(':SCHEDULED')), 'nada disparou (Cloud Tasks é log)').toBe(true);

    // ── 6. PRÉ-SCREENING concluído (evento COMPLETED do serviço, não clique — ver cabeçalho) → R03 vira OK, R04 abre com o S0 ──
    const ev = {
      eventId: crypto.randomUUID(), type: 'COMPLETED', sessionId, workerId, jobPostingId: vacancyId, verdict: null, score: null, source: 'worker',
      occurredAt: new Date().toISOString(),
    };
    const post = await request.post(`${API}/api/internal/prescreening/events`, {
      headers: { 'X-Internal-Secret': SECRET }, data: { message: { data: b64(ev), messageId: '1' }, subscription: 'sub' },
    });
    expect(post.status()).toBe(200);
    const r03Depois = passos(r03[0].id);
    expect(r03Depois.filter((p) => p.startsWith('P_L1:')), 'COMPLETED cancela o lembrete pendente').toEqual(['P_L1:EMAIL:CANCELLED', 'P_L1:WHATSAPP:CANCELLED']);
    expect(r03Depois.filter((p) => p.startsWith('OK:')), 'R03 vira OK nos 2 meios').toEqual(['OK:EMAIL:SCHEDULED', 'OK:WHATSAPP:SCHEDULED']);
    const r04 = instancias(workerId, 'R04_ENCUADRE');
    expect(r04, 'R04 abre com o COMPLETED').toHaveLength(1);
    expect(r04[0].fim).toBe('ABERTA');
    const passosR04 = passos(r04[0].id);
    expect(passosR04.filter((p) => p.startsWith('S0:')), 'R04 tem o S0 nos 2 meios').toEqual(['S0:EMAIL:SCHEDULED', 'S0:WHATSAPP:SCHEDULED']);

    // ── 7. NADA SAIU: zero mensagem enviada de verdade ────────────────────────────────────────────────────────────────
    expect(sql(`SELECT count(*) FROM messaging_outbox WHERE status = 'sent'`), 'nenhum WhatsApp enviado').toBe('0');
  } finally {
    if (workerId) {
      safeSql(`DELETE FROM messaging_outbox WHERE worker_id = '${workerId}'`);
      safeSql(`DELETE FROM regua_instances WHERE worker_id = '${workerId}'`); // passos e sinais caem em CASCADE
      safeSql(`DELETE FROM prescreening_event_receipt WHERE session_id = '${sessionId}'`);
      safeSql(`DELETE FROM domain_events WHERE payload->>'workerId' = '${workerId}'`);
    }
    cleanupWorkerByAuthUid(authUid);
    cleanupMinimalVacancy(vacancyId);
  }
});
