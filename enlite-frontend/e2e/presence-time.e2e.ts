/**
 * presence-time.e2e.ts @integration — spec 126 F6 / CA-9: o painel da coordenação lança, aprova e recusa AJUSTE de hora, contra o stack local INTEIRO
 * (WF + attendance + 2 bancos), engine ABAC LIGADO e staff REAL em grupo (células por SQL). Nenhum `page.route` de dado: o único é o do login (`loginAs`).
 * Tudo pela TELA (click + teclado, nunca `fill()`); nenhuma decisão é gravada por chamada direta de API.
 *
 *  A (presence_time:request + decide)  — lança o ajuste pela tela; o botão de aprovar dele fica DESABILITADO (solicitante não decide o que pediu).
 *  B (presence_time:decide)            — aprova pela tela: a hora entra em `attendance.shift_hours` (+60 min) e a decisão grava o uid de B.
 *  A lança um 2º ajuste, B recusa pela tela: nada entra em `shift_hours`.
 *  C (nenhuma célula)                  — `presence-no-access`; nenhuma tela de ajuste.
 *
 * Todas as contas levam também `presence_exception:review`: a página inteira (fila + abas) é guardada por ela (achado da F6, ver passo0-f6.md).
 * Não roda no CI (nenhum job sobe o attendance): roda no projeto `chromium-admin`, com o stack da F9/F6 (`docker compose -p <projeto>`).
 * Variáveis: PW_BASE_URL, ABAC_API_URL/ABAC_TEST_DB_URL (WF), ATTENDANCE_TEST_DB_URL (banco do attendance), E2E_PG_CONTAINER (o `seedItinerary` semeia o
 * paciente/prestador no MESMO banco do WF). `PERMISSION_CATALOG_SYNC_ENABLED=true` no WF: as células `presence_time:*` entram no catálogo no boot.
 */
import { test, expect, type Page } from '@playwright/test';
import {
  cleanupStaffAndGroup, grantCell, loginAs, pollAuthz, safeSql, seedStaffInGroup, type MockUser,
} from './helpers/abac-stack-helper';
import { cleanupItinerary, seedItinerary, seedTitularAllocation, type ItinerarySeed } from './helpers/itinerary-db-helper';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { attendancePsql, occurrenceIdOf, plusDays, type PendingException } from './helpers/presence-review-seed';

const RUN = `${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
const mk = (nome: string): MockUser => ({ uid: `e2e-pt-${nome}-${RUN}`, email: `pt.${nome}.${RUN}@e2e.test`, role: 'recruiter', country: 'AR' });
const A = mk('a');
const B = mk('b');
const C = mk('c');
const grupos: Record<string, string> = {};

const REVISION = '/admin/presencia/revision';
// Segundas-feiras PASSADAS (14 e 21 dias antes da próxima): o servidor recusa ajuste no futuro e fora do prazo de 60 dias.
// O ajuste cobre 11:xx–12:xx de Buenos Aires (depois do turno medido, 09:00–11:00): são 60 min que só contam se alguém aprovar.
// Os minutos variam por rodada: a linha do ajuste na lista é achada por data + horário, e restos de rodadas anteriores não a confundem.
const minuto = (): string => String(10 + Math.floor(Math.random() * 40));
const MIN_APROVADO = minuto();
const MIN_RECUSADO = String(Number(MIN_APROVADO) === 10 ? 11 : Number(MIN_APROVADO) - 1);

let seed: ItinerarySeed;
let aprovada: PendingException;
let recusada: PendingException;

// 'YYYY-MM-DD' -> teclas do <input type=date> do Chromium em en-US (mm/dd/yyyy). O ano precisa de Tab: aceita até 6 dígitos e não avança sozinho.
const dataTeclas = (ymd: string): string => { const [y, m, d] = ymd.split('-'); return `${m}${d}${y}`; };

/** Escreve num <input type=datetime-local> como uma pessoa: clica no campo e digita os segmentos (mm dd yyyy, Tab, hh mm, AM/PM). */
async function digitarDataHora(page: Page, testid: string, ymd: string, hh12: string, mm: string, ampm: 'AM' | 'PM'): Promise<void> {
  await page.getByTestId(testid).click();
  await page.keyboard.type(dataTeclas(ymd));
  await page.keyboard.press('Tab');
  await page.keyboard.type(`${hh12}${mm}${ampm}`);
}

/** Registro selado SINTÉTICO (`blockchain.record`): desde a 013 todo evento do attendance exige `record_id`. Bytes aleatórios, hash conferido pelo CHECK da tabela. */
function registroSql(id: string): string {
  const ct = randomBytes(32);
  return `INSERT INTO blockchain.record (id, sealed_ref, ciphertext, key_version, network)
    VALUES ('${id}', '${createHash('sha256').update(ct).digest('hex')}:QUJDRA==', decode('${ct.toString('hex')}', 'hex'), 'v1', 'bitcoin');`;
}

/**
 * Turno 09:00–11:00 de Buenos Aires (12:00Z–14:00Z) fechado: CHECK_IN aceito FORA do lugar com a exceção de lugar PENDENTE (nada conta) e CHECK_OUT dentro.
 * Mesmo SQL do `seedPendingException` do irmão, com o `record_id` que a 013 passou a exigir (o helper irmão é anterior a ela e não roda mais).
 */
function semearOcorrenciaPendente(o: { workerId: string; slotId: string; onDate: string; uid: string }): PendingException {
  const occurrenceId = occurrenceIdOf(o.slotId, o.onDate, o.workerId);
  const [eventId, checkoutId, recIn, recOut] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const cols = `(event_id, worker_id, uid, country, occurrence_id, slot_id, on_date, type, device_at, source, integrity_status, app_version,
      lat, lng, accuracy_m, position_at, is_mock, gate_patient_lat, gate_patient_lng, gate_radius_m, gate_accuracy_ceiling_m, distance_m, geo_verdict, server_distance_m, server_verdict, record_id)`;
  const common = `'${o.workerId}', '${o.uid}', 'AR', '${occurrenceId}', '${o.slotId}', '${o.onDate}'`;
  attendancePsql(o.workerId, `
    ${registroSql(recIn)}
    ${registroSql(recOut)}
    INSERT INTO attendance.event ${cols} VALUES
      ('${eventId}', ${common}, 'CHECK_IN', '${o.onDate}T12:00:00Z', 'APP', 'UNAVAILABLE', 'e2e', -34.6040000, -58.3810000, 40.0, '${o.onDate}T12:00:00Z', false,
       -34.6037000, -58.3816000, 100, 50, 180.0, 'INSIDE', 180.0, 'OUTSIDE', '${recIn}'),
      ('${checkoutId}', ${common}, 'CHECK_OUT', '${o.onDate}T14:00:00Z', 'APP', 'UNAVAILABLE', 'e2e', -34.6037000, -58.3816000, 10.0, '${o.onDate}T14:00:00Z', false,
       -34.6037000, -58.3816000, 100, 50, 5.0, 'INSIDE', 5.0, 'INSIDE', '${recOut}');
    INSERT INTO attendance.presence_exception (event_id, kind, reason_code) VALUES ('${eventId}', 'GEO_DECLARED', 'GPS_INDOOR');
  `);
  return { eventId, occurrenceId, onDate: o.onDate };
}

/** `minutos|linhas` da ocorrência em `attendance.shift_hours` (a view que a folha lê), lida do banco do attendance. */
function horasDa(workerId: string, occurrenceId: string): { minutos: number; linhas: number } {
  const out = attendancePsql(workerId, `SELECT coalesce(sum(worked_minutes), 0) || '|' || count(*) FROM attendance.shift_hours WHERE occurrence_id = '${occurrenceId}'`);
  const [minutos, linhas] = (out.split('\n').filter((l) => l.includes('|')).pop() ?? '').split('|').map(Number);
  return { minutos, linhas };
}

/** `estado|solicitante|decisor` do ajuste da ocorrência (estado PENDING sem decisão), ou '' se nada foi lançado. */
function ajusteDe(workerId: string, occurrenceId: string): string {
  const out = attendancePsql(workerId, `SELECT coalesce(d.state, 'PENDING') || '|' || a.requested_by_uid || '|' || coalesce(d.decided_by_uid, '')
      FROM attendance.time_adjustment a LEFT JOIN attendance.time_adjustment_decision d ON d.adjustment_id = a.adjustment_id WHERE a.occurrence_id = '${occurrenceId}'`);
  return out.split('\n').filter((l) => l.includes('|')).pop() ?? '';
}

/** A abre a tela, lança o ajuste pelo diálogo (ids, país, data, de/até e motivo) e vê o aviso de lançado. */
async function lancarComoA(page: Page, o: { occ: PendingException; ymd: string; mm: string; motivo: string }): Promise<void> {
  await loginAs(page, A);
  await page.locator(`a[href="${REVISION}"]`).first().click();
  await expect(page.getByTestId('presence-review-page')).toBeVisible();
  await page.getByTestId('adjustment-open').click();
  await expect(page.getByTestId('adjustment-dialog')).toBeVisible();

  for (const [testid, valor] of [['adjustment-occurrence', o.occ.occurrenceId], ['adjustment-slot', seed.slotId], ['adjustment-worker', seed.titularWorkerId]] as const) {
    await page.getByTestId(testid).click();
    await page.keyboard.type(valor);
  }
  await page.getByTestId('adjustment-country').click();
  await page.locator('[role="option"][data-value="AR"] button').click();
  await page.getByTestId('adjustment-date').click();
  await page.keyboard.type(dataTeclas(o.ymd));
  await digitarDataHora(page, 'adjustment-from', o.ymd, '11', o.mm, 'AM');
  await digitarDataHora(page, 'adjustment-to', o.ymd, '12', o.mm, 'PM');
  await page.getByTestId('adjustment-reason').click();
  await page.locator(`[role="option"][data-value="${o.motivo}"] button`).click();

  await expect(page.getByTestId('adjustment-hint')).toHaveCount(0); // formulário válido: sem dica de problema
  await page.getByTestId('adjustment-submit').click();
  await expect(page.getByTestId('adjustment-dialog')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('adjustment-launched')).toBeVisible();
}

async function abrirAjustes(page: Page): Promise<void> {
  await page.locator(`a[href="${REVISION}"]`).first().click();
  await expect(page.getByTestId('presence-review-page')).toBeVisible();
  await page.getByTestId('presence-tab-adjustments').click();
  await expect(page.getByTestId('adjustments-panel')).toBeVisible();
}

const linha = (page: Page, ymd: string, mm: string) => page.getByTestId('adjustment-row').filter({ hasText: ymd }).filter({ hasText: `11:${mm}` });

test.describe('ajuste de hora 126 — A lança, outra pessoa decide, sem célula não entra @integration', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(240_000);
  // datetime-local lê no fuso do navegador: 11:xx tem de ser 11:xx de Buenos Aires (14:xxZ), dentro da janela da on_date.
  test.use({ timezoneId: 'America/Argentina/Buenos_Aires', locale: 'en-US' });

  test.beforeAll(async ({ request }) => {
    seed = seedItinerary();
    seedTitularAllocation(seed);
    const base = { workerId: seed.titularWorkerId, slotId: seed.slotId, uid: `e2e-pt-worker-${RUN}` };
    aprovada = semearOcorrenciaPendente({ ...base, onDate: plusDays(seed.nextMonday, -14) });
    recusada = semearOcorrenciaPendente({ ...base, onDate: plusDays(seed.nextMonday, -21) });
    const contas: Array<[string, MockUser, Array<[string, string]>]> = [
      ['a', A, [['presence_exception', 'review'], ['presence_time', 'request'], ['presence_time', 'decide']]],
      ['b', B, [['presence_exception', 'review'], ['presence_time', 'decide']]],
      ['c', C, []],
    ];
    for (const [chave, u, celulas] of contas) {
      grupos[chave] = seedStaffInGroup({ uid: u.uid, email: u.email, groupName: `Pt126 ${chave} ${RUN}`, country: 'AR' }).groupId;
      for (const [recurso, acao] of celulas) grantCell(grupos[chave], recurso, acao);
    }
    // O contrato de acesso tem cache no backend: espera as células chegarem ANTES de abrir a tela.
    await pollAuthz(request, A, (b) => b?.permissions?.includes('presence_time:request') && b?.permissions?.includes('presence_time:decide'));
    await pollAuthz(request, B, (b) => b?.permissions?.includes('presence_time:decide'));
  });

  test.afterAll(() => {
    for (const [chave, u] of [['a', A], ['b', B], ['c', C]] as Array<[string, MockUser]>) cleanupStaffAndGroup(u.uid, grupos[chave] ?? '');
    safeSql(`DELETE FROM iam.permission_groups WHERE name LIKE 'Pt126 % ${RUN}'`);
    if (seed) cleanupItinerary(seed); // os fatos do attendance são imutáveis: não há o que apagar lá (ver presence-review-seed.ts)
  });

  test('feliz: A lança o ajuste e não consegue aprová-lo; B aprova pela tela e a hora entra em shift_hours', async ({ page, browser }) => {
    const antes = horasDa(seed.titularWorkerId, aprovada.occurrenceId);
    expect(antes).toEqual({ minutos: 0, linhas: 0 }); // a exceção de lugar semeada está PENDENTE: nada conta ainda

    await lancarComoA(page, { occ: aprovada, ymd: aprovada.onDate, mm: MIN_APROVADO, motivo: 'FORGOT_CHECK_OUT' });
    expect(ajusteDe(seed.titularWorkerId, aprovada.occurrenceId)).toBe(`PENDING|${A.uid}|`);
    expect(horasDa(seed.titularWorkerId, aprovada.occurrenceId)).toEqual(antes); // PENDENTE não conta

    // A abre os pendentes: vê o que lançou, e o aprovar/recusar dele está BLOQUEADO
    await page.getByTestId('presence-tab-adjustments').click();
    const deA = linha(page, aprovada.onDate, MIN_APROVADO);
    await expect(deA).toHaveCount(1);
    await expect(deA.getByTestId('adjustment-own-notice')).toBeVisible();
    await expect(deA.getByTestId('adjustment-approve')).toBeDisabled();
    await expect(deA.getByTestId('adjustment-refuse')).toBeDisabled();
    expect(horasDa(seed.titularWorkerId, aprovada.occurrenceId)).toEqual(antes);

    // B (outra pessoa, outra sessão) aprova pela tela
    const ctxB = await browser.newContext({ timezoneId: 'America/Argentina/Buenos_Aires', locale: 'en-US' });
    try {
      const pageB = await ctxB.newPage();
      await loginAs(pageB, B);
      await abrirAjustes(pageB);
      await expect(pageB.getByTestId('adjustment-open')).toHaveCount(0); // B não tem presence_time:request: sem botão de lançar
      const deB = linha(pageB, aprovada.onDate, MIN_APROVADO);
      await expect(deB).toHaveCount(1);
      await expect(deB.getByTestId('adjustment-own-notice')).toHaveCount(0);
      await expect(deB.getByTestId('adjustment-approve')).toBeEnabled();
      await deB.getByTestId('adjustment-approve').click();
      await expect(linha(pageB, aprovada.onDate, MIN_APROVADO)).toHaveCount(0, { timeout: 20_000 }); // relida do attendance: saiu dos pendentes
    } finally {
      await ctxB.close();
    }

    expect(ajusteDe(seed.titularWorkerId, aprovada.occurrenceId)).toBe(`APPROVED|${A.uid}|${B.uid}`);
    expect(horasDa(seed.titularWorkerId, aprovada.occurrenceId)).toEqual({ minutos: 60, linhas: 1 }); // 11:xx–12:xx = 60 min, e só da aprovada
  });

  test('alternativo 1: B recusa pela tela e a hora NÃO entra em shift_hours', async ({ page, browser }) => {
    const antes = horasDa(seed.titularWorkerId, recusada.occurrenceId);
    expect(antes).toEqual({ minutos: 0, linhas: 0 });
    // controle positivo: o mesmo leitor viu os 60 min da aprovada no teste anterior — o 0 abaixo é "não entrou", não "não medi"
    expect(horasDa(seed.titularWorkerId, aprovada.occurrenceId).minutos).toBe(60);

    await lancarComoA(page, { occ: recusada, ymd: recusada.onDate, mm: MIN_RECUSADO, motivo: 'DEVICE_FAILURE' });
    expect(ajusteDe(seed.titularWorkerId, recusada.occurrenceId)).toBe(`PENDING|${A.uid}|`);

    const ctxB = await browser.newContext({ timezoneId: 'America/Argentina/Buenos_Aires', locale: 'en-US' });
    try {
      const pageB = await ctxB.newPage();
      await loginAs(pageB, B);
      await abrirAjustes(pageB);
      const deB = linha(pageB, recusada.onDate, MIN_RECUSADO);
      await expect(deB).toHaveCount(1);
      await expect(deB.getByTestId('adjustment-refuse')).toBeEnabled();
      await deB.getByTestId('adjustment-refuse').click();
      await expect(linha(pageB, recusada.onDate, MIN_RECUSADO)).toHaveCount(0, { timeout: 20_000 });
    } finally {
      await ctxB.close();
    }

    expect(ajusteDe(seed.titularWorkerId, recusada.occurrenceId)).toBe(`REFUSED|${A.uid}|${B.uid}`);
    expect(horasDa(seed.titularWorkerId, recusada.occurrenceId)).toEqual(antes); // recusado: segue 0 min, 0 linhas
  });

  test('alternativo 2: sem célula C vê "Sin acceso" e nenhuma tela de ajuste', async ({ page }) => {
    await loginAs(page, C);
    await expect(page.locator(`a[href="${REVISION}"]`)).toHaveCount(0);
    await page.goto(REVISION);
    await expect(page.getByTestId('presence-no-access')).toContainText('Sin acceso', { timeout: 20_000 });
    await expect(page.getByTestId('presence-review-page')).toHaveCount(0);
    await expect(page.getByTestId('adjustment-open')).toHaveCount(0);
    await expect(page.getByTestId('presence-tab-adjustments')).toHaveCount(0);
    await expect(page.getByTestId('adjustments-panel')).toHaveCount(0);
  });
});
