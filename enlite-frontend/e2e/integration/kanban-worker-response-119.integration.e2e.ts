/**
 * kanban-worker-response-119.integration.e2e.ts @integration — spec 119 T202 (CA-4)
 *
 * E2E DE TELA, sem mock de resposta: frontend + API + Postgres reais (USE_MOCK_AUTH=true no stack). O SQL só MONTA o cenário
 * (como o seed da 076): nenhum evento é criado pela API, então Calendar/Meet/WhatsApp não são tocados. Dados SINTÉTICOS, sem PII.
 *
 * Vaga com 1 evento de encuadre aberto e 3 prestadores aptos em Completado, todos convocados:
 *   w1 worker_response='confirmed' -> tag "Confirmó"; w2 'declined' -> tag "No puede"; w3 NULL (sem resposta) -> sem tag.
 * Os três mostram "Convocado" (a tag de resposta é ao lado, não no lugar).
 *
 * Pré-condições: API (USE_MOCK_AUTH=true), Vite e Postgres do stack (`E2E_PG_CONTAINER`), como o kanban-bloqueados-067.
 */
import { test, expect, type Page } from '@playwright/test';
import { insertTestPatient, insertBaseVacancy, cleanupTestPatient, cleanupTestWorker } from '../helpers/db-test-helper';
import { insertAptoWorker } from '../helpers/eligibility-worker-helper';
import { loginAsKanbanAdmin, waitForCardInStage, getEncuadreId } from '../helpers/talentumWebhookHelper';
import { runSQL } from '../helpers/patient-detail-a-helper';

const RUN = Date.now().toString(36);
const caseNumber = 960_000 + Math.floor(Math.random() * 30_000);
let patientId = '';
let vacancyId = '';
const workers: string[] = [];

const cardDe = (page: Page, wjaId: string) => page.locator(`[data-testid="kanban-card-${wjaId}"][data-stage]`).first();

test.use({ viewport: { width: 2800, height: 1100 } });

test.describe('Kanban da vaga — resposta do prestador à convocatória (spec 119) @integration', () => {
  test.setTimeout(180_000);

  test.beforeAll(() => {
    const p = insertTestPatient({ withAddress: true, firstName: 'Ficticia', lastName: `Resp119${RUN}` });
    patientId = p.patientId;
    vacancyId = insertBaseVacancy({ patientId, patientAddressId: p.addressId!, caseNumber, status: 'SEARCHING', isDraft: false });
    const code = `ENC-${RUN.toUpperCase().replace(/[^A-Z2-9]/g, 'X').padEnd(6, 'X').slice(0, 6)}`;
    const event = runSQL(
      `INSERT INTO enquadre_events (job_posting_id, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid) ` +
        `VALUES ('${vacancyId}', 'anfitriona.e2e119-${RUN}@example.test', 'Anfitriona Ficticia', now() + interval '2 days', now() + interval '2 days 1 hour', '${code}', 'e2e119-staff') RETURNING id`,
    ).split('\n')[0];
    for (const resp of ['confirmed', 'declined', null]) {
      const w = insertAptoWorker({ docs: 'validated' });
      workers.push(w.workerId);
      runSQL(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ('${w.workerId}', '${vacancyId}', 'COMPLETED', 'talentum')`,
      );
      runSQL(
        `INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid, worker_response, worker_responded_at) ` +
          `VALUES ('${event}', '${vacancyId}', '${w.workerId}', 'e2e119-staff', ${resp ? `'${resp}', now()` : 'NULL, NULL'})`,
      );
    }
  });

  test.afterAll(() => {
    runSQL(`DELETE FROM enquadre_events WHERE job_posting_id = '${vacancyId}'`); // participações saem em cascata
    runSQL(`DELETE FROM encuadres WHERE job_posting_id = '${vacancyId}'`);
    runSQL(`DELETE FROM worker_job_applications WHERE job_posting_id = '${vacancyId}'`);
    for (const w of workers) {
      runSQL(`DELETE FROM worker_documents WHERE worker_id = '${w}'`);
      runSQL(`DELETE FROM worker_availability WHERE worker_id = '${w}'`);
      runSQL(`DELETE FROM worker_service_areas WHERE worker_id = '${w}'`);
      cleanupTestWorker(w);
    }
    runSQL(`DELETE FROM job_postings WHERE id = '${vacancyId}'`);
    cleanupTestPatient(patientId);
  });

  test('CA-4 — card do convocado mostra "Confirmó" / "No puede" ao lado de "Convocado"; sem resposta, só "Convocado"', async ({ page, request }) => {
    const [w1, w2, w3] = workers;
    await loginAsKanbanAdmin(page);
    const wja1 = await getEncuadreId(request, w1, vacancyId);
    const wja2 = await getEncuadreId(request, w2, vacancyId);
    const wja3 = await getEncuadreId(request, w3, vacancyId);
    for (const w of [wja1, wja2, wja3]) expect(w).not.toBe('unknown');

    await waitForCardInStage(page, vacancyId, `kanban-card-${wja1}`, 'COMPLETED');
    for (const w of [wja1, wja2, wja3]) await expect(cardDe(page, w).getByTestId('convocation-badge')).toBeVisible();

    await expect(cardDe(page, wja1).getByTestId('worker-response-badge')).toHaveText('Confirmó');
    await expect(cardDe(page, wja2).getByTestId('worker-response-badge')).toHaveText('No puede');
    await expect(cardDe(page, wja3).getByTestId('worker-response-badge')).toHaveCount(0);
    await expect(page.locator('[data-testid="kanban-board"]')).toHaveScreenshot('worker-response-119-kanban.png', { maxDiffPixelRatio: 0.05 });
  });
});
