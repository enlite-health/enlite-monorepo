/**
 * shift-change-requests-133.integration.e2e.ts @integration @regression (spec 133, B2/P1): coordination answers, on `/admin/turnos/pedidos`, a shift
 * change request of a caregiver. Real screen, API and Postgres; only the auth is simulated (`loginAs`) and attendance, another service, is a local HTTP
 * stub (`attendance-stub.ts`). The request enters by SQL: whoever creates it is the app. Human gestures: `click` and keyboard, no `fill`.
 *
 * Outbound side effects: answering only writes to Postgres; even so, every test requires that the page asked for no real channel host.
 */
import { randomUUID } from 'crypto';
import { test, expect, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mockAdminUserFor, useLancamentoStaff, LANCAMENTO_VIEWPORT_ES_AR } from '../helpers/lancamento-e2e-helper';
import { loginAs } from '../helpers/abac-stack-helper';
import { CADEIA_FORBIDDEN_HOSTS } from '../helpers/cadeia-completa-e2e-helper';
import { escolherNoComboPorValor } from '../helpers/combobox';
import { sqlComVars } from '../helpers/sql-com-vars';
import { diaDaSemana, hojeDoBanco, somaDias } from '../helpers/itinerario-069-flow-helper';
import { semearTitularSegQuaSex, type Cenario } from '../helpers/itinerario-069-seed-helper';
import { openAttendanceStub } from '../helpers/attendance-stub';

const STAFF = mockAdminUserFor('shift-change-133');

const TEXTS = {
  es: {
    refusal: 'Ya hay una entrada registrada en ese turno de hoy. No se la puede sacar.',
    unverified: 'La sacamos del turno, pero no pudimos verificar si ya había una entrada registrada hoy. Revisalo en el control de asistencia.',
  },
  'pt-BR': {
    refusal: 'Já há uma entrada registrada nesse turno de hoje. Não é possível tirá-la.',
    unverified: 'Ela saiu do turno, mas não foi possível conferir se já havia uma entrada registrada hoje. Verifique no controle de presença.',
  },
} as const;
type Language = keyof typeof TEXTS;
const LANGUAGES = Object.keys(TEXTS) as Language[];

interface Scene {
  chain: Cenario;
  requestId: string;
  date: string;
  cleanup: () => void;
}

/** Her shifts are today at 23:59, which has not started yet, and in 2 and 4 days: the scene holds on whatever day the suite runs. */
async function seedScene(request: APIRequestContext, kind: 'TIME' | 'CANCEL' | 'OTHER', daysAhead: 0 | 2): Promise<Scene> {
  const today = hojeDoBanco();
  const weekday = diaDaSemana(today);
  const chain = await semearTitularSegQuaSex(request, {
    schedule: [0, 2, 4].map((n) => ({ dayOfWeek: (weekday + n) % 7, startTime: n === 0 ? '23:59' : '08:00', durationMinutes: 240 })),
  });
  const cleanup = (): void => {
    sqlComVars("DELETE FROM patient_itinerary_worker_request WHERE worker_id = :'w'::uuid", { w: chain.titular });
    chain.seed.cleanup();
  };
  const date = somaDias(today, daysAhead);
  const requestId = randomUUID();
  try {
    const stored = sqlComVars(
      `INSERT INTO patient_itinerary_worker_request (id, worker_id, slot_id, on_date, kind, device_submitted_at, app_version)
       SELECT :'id'::uuid, :'w'::uuid, s.id, :'d'::date, :'k', now(), '1.2.3' FROM patient_itinerary_slot s
        WHERE s.contracted_service_id = :'s'::uuid AND s.weekday = extract(dow FROM :'d'::date) RETURNING 1`,
      { id: requestId, w: chain.titular, d: date, k: kind, s: chain.serviceId },
    );
    expect(stored.split('\n')[0], 'one request stored').toBe('1');
  } catch (err) {
    cleanup();
    throw err;
  }
  return { chain, requestId, date, cleanup };
}

/** `decision|open absences of the service on that date|who covers`. */
const written = (s: Scene): string =>
  sqlComVars(
    `SELECT coalesce(r.decision, '-') || '|' || count(b.id) || '|' || coalesce(max(b.substitute_worker_id::text), '-')
       FROM patient_itinerary_worker_request r
       JOIN patient_itinerary_assignment a ON a.slot_id = r.slot_id AND a.worker_id = r.worker_id
       LEFT JOIN patient_itinerary_absence b ON b.assignment_id = a.id AND b.on_date = r.on_date AND b.cancelled_at IS NULL
      WHERE r.id = :'id'::uuid GROUP BY r.decision`,
    { id: s.requestId },
  );

const rowOf = (page: Page, s: Scene): Locator => page.locator(`[data-testid="shift-change-row"][data-request-id="${s.requestId}"]`);
const shown = (iso: string): string => iso.split('-').reverse().join('/');

/** The queue is shared with the other specs: it reads on until the row shows up or the queue ends. */
async function findRow(page: Page, s: Scene): Promise<Locator> {
  const row = rowOf(page, s);
  const more = page.getByTestId('shift-change-load-more');
  await expect(async () => {
    if (await row.isVisible()) return;
    if (await more.isEnabled({ timeout: 500 })) await more.click();
    await expect(row).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  return row;
}

async function openQueue(page: Page, language: Language = 'es'): Promise<void> {
  await loginAs(page, STAFF);
  if (language === 'es') await page.getByRole('link', { name: 'Pedidos de turno' }).click();
  else await page.goto(`/admin/turnos/pedidos?lng=${language}`);
  await expect(page).toHaveURL(/\/admin\/turnos\/pedidos/);
  await expect(page.getByTestId('shift-change-page')).toBeVisible({ timeout: 15_000 });
}

/** Clicks and returns the REAL answer of `POST …/<action>`. */
async function answer(page: Page, action: 'decline' | 'release', click: () => Promise<void>): Promise<{ status: number; body: { code?: string; data?: Record<string, unknown> } }> {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && new RegExp(`/shift-change-requests/[^/]+/${action}$`).test(r.url())),
    click(),
  ]);
  return { status: response.status(), body: await response.json() };
}

async function release(page: Page, row: Locator): Promise<ReturnType<typeof answer>> {
  await row.getByTestId('shift-change-release').click();
  await expect(page.getByTestId('shift-change-release-confirm')).toBeDisabled();
  await escolherNoComboPorValor(page, page.getByTestId('shift-change-reason'), 'OTHER');
  return answer(page, 'release', () => page.getByTestId('shift-change-release-confirm').click());
}

const attach = async (page: Page, info: TestInfo, name: string): Promise<void> =>
  info.attach(name, { body: await page.screenshot({ animations: 'disabled', caret: 'hide' }), contentType: 'image/png' });

test.describe('shift-change-requests-133: coordination answers the caregiver @integration @regression', () => {
  test.use({ ...LANCAMENTO_VIEWPORT_ES_AR, deviceScaleFactor: 1 });
  test.describe.configure({ mode: 'serial' }); // the attendance stub takes a fixed port
  test.setTimeout(180_000);
  useLancamentoStaff(STAFF, 'E2E Shift Change 133');

  let forbidden: string[];
  test.beforeEach(({ page }) => {
    forbidden = [];
    page.on('request', (r) => {
      const host = new URL(r.url()).hostname;
      if (CADEIA_FORBIDDEN_HOSTS.test(host)) forbidden.push(host);
    });
  });
  test.afterEach(() => expect(forbidden, 'no real channel host asked by the page').toEqual([]));

  test('"Mantener el turno": the request leaves "Pendientes" and shows up in "Respondidos", and the shift stays', async ({ page, request }, info) => {
    const scene = await seedScene(request, 'CANCEL', 2);
    try {
      await openQueue(page);
      const row = await findRow(page, scene);
      await expect(row).toContainText(`${shown(scene.date)} · 08:00–12:00`);
      await expect(row).toContainText('Cancelar el turno');
      await attach(page, info, 'pendientes');

      const { status } = await answer(page, 'decline', () => row.getByTestId('shift-change-decline').click());
      expect(status).toBe(200);
      await expect(rowOf(page, scene)).toHaveCount(0);
      await page.getByTestId('shift-change-filter-decided').click();
      await expect(await findRow(page, scene)).toContainText('Mantiene el turno');
      await attach(page, info, 'respondidos');
      expect(written(scene)).toBe('DECLINED|0|-');
    } finally {
      scene.cleanup();
    }
  });

  for (const language of LANGUAGES) {
    test(`"Sacarla del turno" with a request to change the time (${language}): warns, leaves the day uncovered, and the read-back shows it answered`, async ({ page, request }, info) => {
      const scene = await seedScene(request, 'TIME', 2);
      const attendance = await openAttendanceStub('OPEN'); // if the API asked about a future shift, it would refuse
      try {
        await openQueue(page, language);
        const row = await findRow(page, scene);
        await row.getByTestId('shift-change-release').click();
        const dialog = page.getByTestId('shift-change-release-dialog');
        await expect(dialog).toContainText(language === 'es' ? `El turno del ${shown(scene.date)} queda sin cubrir` : `O turno de ${shown(scene.date)} fica sem cobertura`);
        await expect(dialog).toContainText(language === 'es' ? 'Esto no cambia el horario: la saca de este turno.' : 'Isto não muda o horário: tira a cuidadora deste turno.');
        await attach(page, info, `dialog-${language}`);
        await expect(dialog).toHaveScreenshot(`shift-change-dialog-${language}.png`, { maxDiffPixelRatio: 0.05 });
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);

        expect((await release(page, row)).status).toBe(200);
        await expect(rowOf(page, scene)).toHaveCount(0);
        await expect(page.getByTestId('shift-change-notice')).toHaveCount(0);
        await page.getByTestId('shift-change-filter-decided').click();
        await expect(await findRow(page, scene)).toContainText(language === 'es' ? 'Salió del turno' : 'Saiu do turno');
        expect(written(scene)).toBe('RELEASED|1|-');
        expect(attendance.asked).toEqual([]);
      } finally {
        await attendance.close();
        scene.cleanup();
      }
    });

    test(`today WITH a registered check-in (${language}): shows the refusal in the dialog and writes nothing`, async ({ page, request }, info) => {
      const scene = await seedScene(request, 'OTHER', 0);
      const attendance = await openAttendanceStub('OPEN');
      try {
        await openQueue(page, language);
        const { status, body } = await release(page, await findRow(page, scene));
        expect([status, body.code]).toEqual([409, 'CHECK_IN_ALREADY_REGISTERED']);
        await expect(page.getByTestId('shift-change-dialog-error')).toHaveText(TEXTS[language].refusal);
        await attach(page, info, `refusal-${language}`);
        expect(written(scene)).toBe('-|0|-');
      } finally {
        await attendance.close();
        scene.cleanup();
      }
    });

    test(`today with attendance OUT (${language}): she is off the shift and the screen says it could not be checked`, async ({ page, request }, info) => {
      const scene = await seedScene(request, 'CANCEL', 0); // no stub open: the connection of the API is refused
      try {
        await openQueue(page, language);
        const { status, body } = await release(page, await findRow(page, scene));
        expect([status, body.data?.presenceUnverified]).toEqual([200, true]);
        const notice = page.getByTestId('shift-change-notice');
        await expect(notice).toHaveText(TEXTS[language].unverified);
        await attach(page, info, `unverified-${language}`);
        await expect(notice).toHaveScreenshot(`shift-change-unverified-${language}.png`, { maxDiffPixelRatio: 0.05 });
        expect(written(scene)).toBe('RELEASED|1|-');
      } finally {
        scene.cleanup();
      }
    });
  }
});
