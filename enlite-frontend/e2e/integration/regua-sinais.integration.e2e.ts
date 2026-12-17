/**
 * regua-sinais.integration.e2e.ts @integration — spec 123 T065 (CA-6, DF-14)
 *
 * E2E DE TELA, sem mock de dado: frontend + API + Postgres reais (stack `regua123`, USE_MOCK_AUTH=true). O SQL só MONTA o cenário
 * (instâncias/sinais da régua, como o seed da 119); o efeito de cada botão é lido de volta do banco depois do clique.
 * O sinal é um chip no card do Kanban, NÃO move a coluna (DF-14). Massa SINTÉTICA (sobrenome " QA", e-mails @example.test), sem PII.
 *
 * Side-effects: nenhum evento de Calendar/Meet é criado (o S2 só OFERECE 3 horários), o outbox só enfileira passos futuros (SCHEDULED)
 * e a API do stack tem Twilio/SendGrid sem destino real. Nada sai da máquina.
 *
 *   feliz        — CALL_PROFILE: "Ligação feita" fecha o sinal e adianta o F para ~24 h depois (R02)
 *   alternativo  — VALIDATE_SHIFTS (S1b): "Aprovar para encuadre" fecha o sinal e o S2 nasce com 3 horários
 *   alternativo  — BLOCKED_PRESCREENING: "Encerrar" só fecha o sinal
 *
 * Como rodar (de enlite-frontend/): stack `docker compose ... -p regua123 up -d --build postgres api` (API :8089, Postgres :5434),
 * Vite do CI (sem emulador) em PW_BASE_URL. As 4 variáveis abaixo são OBRIGATÓRIAS — sem elas os helpers caem nos defaults
 * (`enlite-postgres` e `localhost:5439`), e nesta máquina 5439 é o cloud-sql-proxy do PRD. O spec recusa rodar sem elas.
 * `[::1]` de propósito: no IPv4 de `localhost:5434` pode haver um cloud-sql-proxy do stg; o Docker publica no IPv6.
 * Vite do CI (de enlite-frontend/, o mesmo env do passo "Sobe o dev server" de _frontend-integration.yml; sem os VITE_FIREBASE_* a tela de login fica em branco):
 *   env -u VITE_FIREBASE_AUTH_EMULATOR VITE_API_WORKER_FUNCTIONS_URL=http://localhost:8089 VITE_USE_PUBLIC_JOBS_API=true \
 *     VITE_FIREBASE_API_KEY=fake-api-key-for-e2e VITE_FIREBASE_AUTH_DOMAIN=demo-e2e.firebaseapp.com VITE_FIREBASE_PROJECT_ID=demo-e2e \
 *     VITE_FIREBASE_STORAGE_BUCKET=demo-e2e.appspot.com VITE_FIREBASE_MESSAGING_SENDER_ID=000000000000 \
 *     VITE_FIREBASE_APP_ID=1:000000000000:web:0000000000000000000000 npx vite --port 5179 --strictPort
 *   E2E_PG_CONTAINER=regua123-postgres E2E_BACKEND_URL=http://localhost:8089 PW_BASE_URL=http://localhost:5179 \
 *   ABAC_TEST_DB_URL='postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e' \
 *     npx playwright test --project=integration e2e/integration/regua-sinais.integration.e2e.ts
 */
import { test, expect, type Page } from '@playwright/test';
import { insertTestPatient, insertBaseVacancy, cleanupTestPatient, cleanupTestWorker } from '../helpers/db-test-helper';
import { insertAptoWorker, cleanupEligibilityWorkerChildren } from '../helpers/eligibility-worker-helper';
import { loginAsKanbanAdmin, waitForCardInStage, getEncuadreId } from '../helpers/talentumWebhookHelper';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { safeSql, scalar } from '../helpers/abac-stack-helper';
import { seedInterviewHost, cleanupInterviewHosts } from '../helpers/interview-host-seed';

const RUN = Date.now().toString(36);
const HOST_EMAIL = `recrutadora.regua123p.${RUN}@example.test`;
const caseNumber = 940_000 + Math.floor(Math.random() * 40_000);
const HOUR_MS = 3_600_000;

let ambienteOk = false;
let patientId = '';
let vacancyId = '';
const workers: Record<'ligar' | 'duvida' | 'bloqueado', string> = { ligar: '', duvida: '', bloqueado: '' };
const signals = {} as Record<keyof typeof workers, string>;

const sql = (q: string) => runSQL(q).split('\n')[0];
const cardDe = (page: Page, wjaId: string) => page.locator(`[data-testid="kanban-card-${wjaId}"][data-stage]`).first();

/** Instância aberta da régua + 1 sinal aberto; devolve o id do sinal. */
function semearSinal(workerId: string, regua: string, jobId: string | null, startedAgoH: number, kind: string): string {
  const instance = sql(
    `INSERT INTO regua_instances (regua, worker_id, job_posting_id, started_at) ` +
      `VALUES ('${regua}', '${workerId}', ${jobId ? `'${jobId}'` : 'NULL'}, now() - interval '${startedAgoH} hours') RETURNING id`,
  );
  const id = sql(`INSERT INTO regua_recruiter_signals (instance_id, kind) VALUES ('${instance}', '${kind}') RETURNING id`);
  if (regua === 'R02_PENDING_PROFILE') {
    // T3 já disparou (por isso há sinal); o F está no teto de 72 h, longe do "+24 h" que o botão deve gravar.
    runSQL(`INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status) VALUES ('${instance}', 'T3', 'TIMER', 'NONE', now() - interval '1 hour', 'FIRED')`);
    for (const medium of ['WHATSAPP', 'EMAIL']) {
      runSQL(`INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status) VALUES ('${instance}', 'F', '${medium}', 'NONE', now() + interval '72 hours', 'SCHEDULED')`);
    }
  }
  return id;
}

async function abrirCardComSinal(page: Page, request: Parameters<typeof getEncuadreId>[0], who: keyof typeof workers) {
  const wja = await getEncuadreId(request, workers[who], vacancyId);
  expect(wja).not.toBe('unknown');
  await waitForCardInStage(page, vacancyId, `kanban-card-${wja}`, 'COMPLETED');
  const card = cardDe(page, wja);
  await expect(card.getByTestId(`regua-signal-chip-${signals[who]}`)).toBeVisible();
  return { card, bloco: card.getByTestId(`regua-signal-${signals[who]}`) };
}

// Vídeo ligado (CA-6): a prova do clique fica na pasta de resultados.
test.use({ viewport: { width: 2800, height: 1100 }, video: 'on' });

// serial: os 3 cenários compartilham a mesma vaga/AT semeados em beforeAll (cada um usa o SEU card).
test.describe.configure({ mode: 'serial' });

test.describe('Kanban da vaga — sinais do recrutador da régua (spec 123) @integration', () => {
  test.setTimeout(180_000);

  test.beforeAll(async ({ browser, baseURL }) => {
    // Trava ANTES de qualquer SQL: os dois canais (docker exec e psql do host) têm de apontar para o MESMO banco do stack.
    if (!process.env.E2E_PG_CONTAINER || !process.env.ABAC_TEST_DB_URL || !process.env.E2E_BACKEND_URL) {
      throw new Error('Defina E2E_PG_CONTAINER, E2E_BACKEND_URL e ABAC_TEST_DB_URL (ver cabeçalho do spec): os defaults apontam para outro banco.');
    }
    // O Vite de PW_BASE_URL precisa da config Firebase FALSA do CI; sem ela a tela de login nem monta (tela em branco) e o teste morre 180 s depois
    // no `fill` do e-mail, sem dizer por quê. Mede aqui, antes de semear qualquer coisa.
    const probe = await browser.newPage();
    try {
      await probe.goto(`${baseURL}/login`);
      await probe.locator('input[type="email"]').waitFor({ timeout: 20_000 });
    } catch {
      throw new Error(`A tela de login não montou em ${baseURL}. Suba o Vite do CI (VITE_FIREBASE_* falsos, ver cabeçalho do spec), nunca \`vite\` puro.`);
    } finally {
      await probe.close();
    }
    const SYS = 'SELECT system_identifier FROM pg_control_system()';
    expect(scalar(SYS), 'docker exec e psql do host devem cair no mesmo Postgres').toBe(sql(SYS));
    ambienteOk = true;
    const p = insertTestPatient({ withAddress: true, firstName: 'Ficticia', lastName: `Regua123 QA ${RUN}` });
    patientId = p.patientId;
    vacancyId = insertBaseVacancy({ patientId, patientAddressId: p.addressId!, caseNumber, status: 'SEARCHING', isDraft: false });
    // Recrutadora da vaga com agenda (dublê do stack): sem ela o S2 nasceria pulado e o teste provaria outra coisa.
    seedInterviewHost({ email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    runSQL(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ('${HOST_EMAIL}', 'ihost-${HOST_EMAIL}', 'linked')`);
    runSQL(`UPDATE job_postings SET assignee_uid = 'ihost-${HOST_EMAIL}', timezone = 'America/Argentina/Buenos_Aires' WHERE id = '${vacancyId}'`);

    for (const who of ['ligar', 'duvida', 'bloqueado'] as const) {
      workers[who] = insertAptoWorker({ docs: 'validated', firstName: 'Ficticia', lastName: `Sinal ${who} QA` }).workerId; // apto = card em Completado
      runSQL(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ('${workers[who]}', '${vacancyId}', 'COMPLETED', 'talentum')`,
      );
    }
    signals.ligar = semearSinal(workers.ligar, 'R02_PENDING_PROFILE', null, 25, 'CALL_PROFILE');
    signals.duvida = semearSinal(workers.duvida, 'R04_ENCUADRE', vacancyId, 1, 'VALIDATE_SHIFTS');
    signals.bloqueado = semearSinal(workers.bloqueado, 'R03_PRESCREENING', vacancyId, 49, 'BLOCKED_PRESCREENING');
  });

  test.afterAll(() => {
    if (!ambienteOk) return; // trava do beforeAll falhou: não há o que limpar e o default de safeSql não é este stack
    const ids = Object.values(workers).filter(Boolean).map((w) => `'${w}'`).join(',');
    if (ids) {
      safeSql(`DELETE FROM messaging_outbox WHERE worker_id IN (${ids})`);
      safeSql(`DELETE FROM regua_instances WHERE worker_id IN (${ids})`); // passos e sinais caem em CASCADE
      safeSql(`DELETE FROM worker_job_applications WHERE worker_id IN (${ids})`);
    }
    safeSql(`DELETE FROM encuadres WHERE job_posting_id = '${vacancyId}'`);
    for (const w of Object.values(workers)) if (w) { cleanupEligibilityWorkerChildren(w); cleanupTestWorker(w); }
    safeSql(`DELETE FROM job_postings WHERE id = '${vacancyId}'`);
    if (patientId) cleanupTestPatient(patientId);
    safeSql(`DELETE FROM tactiq_links WHERE lower(host_email) = lower('${HOST_EMAIL}')`);
    cleanupInterviewHosts([HOST_EMAIL]);
  });

  test('feliz — "Ligação feita" no chip de ligar fecha o sinal e adianta o F para ~24 h depois, sem mover o card', async ({ page, request }) => {
    await loginAsKanbanAdmin(page);
    const { card, bloco } = await abrirCardComSinal(page, request, 'ligar');
    await expect(bloco).toContainText('Llamar'); // texto es do chip vem do i18n (aqui só prova que renderizou algo humano)
    await expect(bloco).toHaveScreenshot('regua-sinal-chip-ligar.png', { maxDiffPixelRatio: 0.02 });

    const antes = Date.now();
    await bloco.getByTestId(`regua-signal-action-${signals.ligar}-CALL_DONE`).click();
    await expect(page.getByTestId(`regua-signal-chip-${signals.ligar}`)).toHaveCount(0);
    await expect(card).toHaveAttribute('data-stage', 'COMPLETED'); // sinal não move coluna (DF-14)

    expect(sql(`SELECT resolution FROM regua_recruiter_signals WHERE id = '${signals.ligar}'`)).toBe('CALL_DONE');
    const due = runSQL(
      `SELECT extract(epoch FROM s.due_at) * 1000 FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id ` +
        `WHERE i.worker_id = '${workers.ligar}' AND s.step_code = 'F' AND s.status = 'SCHEDULED'`,
    ).split('\n').map(Number);
    expect(due).toHaveLength(2); // WhatsApp + e-mail
    for (const d of due) {
      expect(d).toBeGreaterThanOrEqual(antes + 24 * HOUR_MS - 60_000);
      expect(d).toBeLessThan(antes + 36 * HOUR_MS); // muito antes dos 72 h semeados
    }
  });

  test('alternativo — "Aprovar para encuadre" no sinal de validar horários fecha o sinal e o S2 nasce com 3 horários', async ({ page, request }) => {
    await loginAsKanbanAdmin(page);
    const { bloco } = await abrirCardComSinal(page, request, 'duvida');
    await expect(bloco).toHaveScreenshot('regua-sinal-chip-validar-horarios.png', { maxDiffPixelRatio: 0.02 });
    expect(sql(`SELECT count(*) FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id WHERE i.worker_id = '${workers.duvida}'`)).toBe('0');

    await bloco.getByTestId(`regua-signal-action-${signals.duvida}-APPROVED`).click();
    await expect(page.getByTestId(`regua-signal-chip-${signals.duvida}`)).toHaveCount(0);

    expect(sql(`SELECT resolution FROM regua_recruiter_signals WHERE id = '${signals.duvida}'`)).toBe('APPROVED');
    const s2 = runSQL(
      `SELECT s.medium || ':' || s.status || ':' || cardinality(s.offered_slots) FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id ` +
        `WHERE i.worker_id = '${workers.duvida}' AND s.step_code = 'S2' ORDER BY s.medium`,
    ).split('\n');
    expect(s2).toEqual(['EMAIL:SCHEDULED:3', 'WHATSAPP:SCHEDULED:3']);
  });

  test('alternativo — "Encerrar" no sinal de bloqueados só fecha o sinal, sem passo novo', async ({ page, request }) => {
    await loginAsKanbanAdmin(page);
    const { card, bloco } = await abrirCardComSinal(page, request, 'bloqueado');
    await expect(bloco).toHaveScreenshot('regua-sinal-chip-bloqueados.png', { maxDiffPixelRatio: 0.02 });

    await bloco.getByTestId(`regua-signal-action-${signals.bloqueado}-DISMISSED`).click();
    await expect(page.getByTestId(`regua-signal-chip-${signals.bloqueado}`)).toHaveCount(0);
    await expect(card).toHaveAttribute('data-stage', 'COMPLETED');

    expect(sql(`SELECT resolution FROM regua_recruiter_signals WHERE id = '${signals.bloqueado}'`)).toBe('DISMISSED');
    expect(sql(`SELECT count(*) FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id WHERE i.worker_id = '${workers.bloqueado}'`)).toBe('0');
  });
});
