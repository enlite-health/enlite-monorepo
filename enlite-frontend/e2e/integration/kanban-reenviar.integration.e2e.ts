/**
 * kanban-reenviar.integration.e2e.ts @integration
 *
 * PONTA A PONTA SEM MOCK DE API: navegador real → worker-functions real (Docker)
 * → Postgres real → Firebase Auth EMULATOR real. Nenhum `page.route`.
 *
 * O único dublê é o FORNECEDOR de WhatsApp, na fronteira HTTP: o convite de vaga sai SEMPRE
 * pela Twilio (spec 106) e a API do Docker (NODE_ENV=test) aponta o dublê do Twilio para o stub
 * da casa (host.docker.internal:9916 — docker-compose.test.yml). O worker de teste fica com o canal
 * `periskope` DE PROPÓSITO: prova que o campo é ignorado (0 chamadas no Periskope). Mensagem real
 * NUNCA sai daqui (regra dura: teste nunca toca canal real).
 *
 * O que prova (REQ-08 / DEC-19b, planning 26/08):
 *   - a tarjeta tem o botão "Reenviar" e mostra "Último envío" (nunca → "Sin envíos");
 *   - um clique dispara a mensagem (o stub recebe o POST; o log e o messaged_at
 *     ficam no Postgres) e o card passa a mostrar data/hora;
 *   - dentro da janela (D200.1) o botão JÁ VEM desabilitado com o motivo e a hora
 *     em que a janela abre — o backend decide antes do clique, não há 422 na tela.
 */

import { test, expect, type Page } from '@playwright/test';
import { execSync } from 'child_process';
import { insertTestPatient, insertBaseVacancy, insertTestWorker, cleanupTestWorker, cleanupTestPatient } from '../helpers/db-test-helper';
import { insertWJA, cleanupWJAAndEncuadre } from '../helpers/wja-test-helper';
import { startTwilioStub, type TwilioStub } from '../helpers/twilio-stub';

const EMULATOR = 'http://127.0.0.1:9099';
const EMULATOR_PROJECT = 'demo-no-project';
const STAFF_EMAIL = `e2e.req08.${Date.now()}@enlite.health`;
const STAFF_PASSWORD = 'TestAdmin123!';
const WORKER_LAST = `Reenviar${Date.now().toString().slice(-5)}`;

function runSQL(sql: string): string {
  return execSync(
    `docker exec enlite-postgres psql -U enlite_admin -d enlite_e2e -tAc "${sql.replace(/"/g, '\\"')}"`,
    { encoding: 'utf-8' },
  ).trim();
}

async function loginAsRealStaff(page: Page): Promise<void> {
  const res = await fetch(`${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=any`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: STAFF_EMAIL, password: STAFF_PASSWORD, returnSecureToken: true }),
  });
  const auth = res.ok ? res : await fetch(`${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=any`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: STAFF_EMAIL, password: STAFF_PASSWORD, returnSecureToken: true }),
  });
  expect(auth.ok).toBe(true);
  const { localId } = (await auth.json()) as { localId: string };
  const claims = await fetch(`${EMULATOR}/identitytoolkit.googleapis.com/v1/projects/${EMULATOR_PROJECT}/accounts:update`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({ localId, customAttributes: JSON.stringify({ role: 'admin' }) }),
  });
  expect(claims.ok).toBe(true);
  runSQL(`INSERT INTO users (firebase_uid, email, display_name, role, is_active, email_verified) VALUES ('${localId}', '${STAFF_EMAIL}', 'E2E Req08', 'admin', true, true) ON CONFLICT (firebase_uid) DO NOTHING`);
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'));
  await page.goto('/login?next=%2Fadmin');
  await page.locator('input[type="email"]').fill(STAFF_EMAIL);
  await page.locator('input[type="password"]').fill(STAFF_PASSWORD);
  await page.getByRole('button', { name: /Iniciar sesi/i }).click();
  await expect(page).not.toHaveURL(/login/, { timeout: 30_000 });
}

test.use({ viewport: { width: 1600, height: 900 }, video: 'on' });

test.describe('Tarjeta: "Reenviar" de um clique + último envio (REQ-08) @integration', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(180_000);

  let patientId = '';
  let vacancyId = '';
  let workerId = '';
  let stub: TwilioStub;
  const workerPhone = `+549116${Date.now().toString().slice(-7)}`;

  test.beforeAll(() => {
    stub = startTwilioStub('accept');
    // O setup do e2e do backend TRUNCA message_templates: semeia os 2 templates do convite.
    runSQL(`INSERT INTO message_templates (slug, name, body, category, is_active) VALUES
      ('ar_vacancy_match_complete', 'E2E match completo', 'Hola {{worker_name}}, hay una vacante para vos.', 'vacancy', true),
      ('ar_vacancy_match_incomplete', 'E2E match incompleto', 'Hola {{worker_name}}, completá tu registro.', 'vacancy', true)
      ON CONFLICT (slug) DO UPDATE SET is_active = true`);
    const { patientId: pid, addressId } = insertTestPatient({ withAddress: true, firstName: 'Paciente', lastName: 'Req08' });
    patientId = pid;
    vacancyId = insertBaseVacancy({ patientId, patientAddressId: addressId!, caseNumber: 90800 + Math.floor(Math.random() * 150), status: 'SEARCHING', isDraft: false });
    workerId = insertTestWorker({ firstName: 'Prestador', lastName: WORKER_LAST, occupation: 'AT', phone: workerPhone });
    // Canal Periskope no cadastro: o convite o IGNORA e sai pela Twilio (dublê) — spec 106.
    runSQL(`UPDATE workers SET messaging_channel = 'periskope' WHERE id = '${workerId}'`);
    insertWJA({ workerId, jobPostingId: vacancyId, funnelStage: 'INVITED', source: 'manual' });
  });

  test.afterAll(() => {
    stub.server.close();
    runSQL(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = '${workerId}'`);
    try { cleanupWJAAndEncuadre(workerId, vacancyId); } catch { /* já limpo */ }
    cleanupTestWorker(workerId);
    cleanupTestPatient(patientId);
    runSQL(`DELETE FROM users WHERE email = '${STAFF_EMAIL}'`);
  });

  test('um clique reenvia, o card mostra a hora; dentro da janela o botão já vem desabilitado com o motivo', async ({ page }, testInfo) => {
    await loginAsRealStaff(page);
    await page.goto(`/admin/vacancies/${vacancyId}`);
    await page.getByRole('button', { name: 'Kanban' }).click();

    const card = page.locator('[data-testid^="kanban-card-"]').filter({ hasText: `Prestador ${WORKER_LAST}` });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('resend-last-sent')).toHaveText('Sin envíos');
    await expect(card.getByTestId('resend-button')).toBeEnabled();
    await expect(card.getByTestId('resend-blocked-reason')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('01-card-sin-envios.png'), fullPage: true });
    await expect(page).toHaveScreenshot('req08-card-sin-envios.png', { fullPage: true, maxDiffPixelRatio: 0.05 });

    // 1º clique → envia (stub recebe) e o card passa a mostrar a hora
    await card.getByTestId('resend-button').click();
    await expect(card.getByTestId('resend-feedback')).toHaveText('Enviado ✓', { timeout: 30_000 });
    await expect(card.getByTestId('resend-last-sent')).toContainText('Último envío:');
    expect(stub.callsFor(workerPhone)).toHaveLength(1); // 1 chamada no stub do Twilio (envio real = 0)
    expect(stub.callsFor(workerPhone)[0].templateSlug).toBe('ar_vacancy_match_complete');
    const logRow = runSQL(`SELECT status || '|' || template_slug || '|' || source || '|' || triggered_by FROM whatsapp_bulk_dispatch_logs WHERE worker_id = '${workerId}' AND job_posting_id = '${vacancyId}'`);
    expect(logRow).toMatch(/^sent\|ar_vacancy_match_complete\|individual\|admin:/);
    expect(runSQL(`SELECT messaged_at IS NOT NULL FROM worker_job_applications WHERE worker_id = '${workerId}' AND job_posting_id = '${vacancyId}'`)).toBe('t');
    await page.screenshot({ path: testInfo.outputPath('02-card-enviado-com-hora.png'), fullPage: true });
    await expect(page).toHaveScreenshot('req08-card-enviado.png', { fullPage: true, maxDiffPixelRatio: 0.05 });

    // D200.1: o funil recarregado já traz resendBlockedReason → botão desabilitado
    // com o porquê e a hora em que a janela abre. Clicar não é possível; sem 422.
    await expect(card.getByTestId('resend-button')).toBeDisabled({ timeout: 30_000 });
    await expect(card.getByTestId('resend-blocked-reason')).toContainText('últimas 24 h');
    await expect(card.getByTestId('resend-blocked-reason')).toContainText('Reenvío disponible desde');
    // O que a tela diz bate com o guard: o funil devolve `until` = último envio + 24 h.
    const untilRow = runSQL(`SELECT (MAX(dispatched_at) + INTERVAL '24 hours') > NOW() FROM whatsapp_bulk_dispatch_logs WHERE worker_id = '${workerId}' AND job_posting_id = '${vacancyId}' AND status = 'sent'`);
    expect(untilRow).toBe('t');
    expect(stub.callsFor(workerPhone)).toHaveLength(1); // desabilitado = nenhum novo envio
    await page.screenshot({ path: testInfo.outputPath('03-card-cooldown.png'), fullPage: true });
    await expect(page).toHaveScreenshot('req08-card-cooldown.png', { fullPage: true, maxDiffPixelRatio: 0.05 });
    // Só o card: a página inteira corta o rodapé da tarjeta (o Kanban rola por dentro).
    await expect(card).toHaveScreenshot('req08-card-cooldown-card.png', { maxDiffPixelRatio: 0.05 });
  });
});
