/**
 * period-close.e2e.ts @integration — spec 126 F8: o painel de FECHAMENTO DO PERÍODO (`PeriodClosePanel`, em `/admin/presencia/revision`) contra o stack local
 * INTEIRO (WF + attendance + 2 bancos), engine ABAC LIGADO e staff REAL em grupo (células por SQL). Nenhum `page.route` de dado: o único é o do login
 * (`loginAs`). Tudo pela TELA (click + teclado, nunca `fill()`); o EFEITO é conferido lendo o estado no attendance (`GET /internal/v1/payroll/state`).
 *
 *  A (payroll_period:close + reopen) · B (só reopen) — ambas levam `presence_exception:review`: a página inteira é guardada por ela (achado da F6).
 *  feliz         — A fecha um mês sem pendência (CLOSED), pede a reabertura (REOPENING; o aprovar dela fica travado), B aprova (OPEN). B não vê o botão de fechar.
 *  alternativo 1 — mês com 1 pendência de lugar: fechar recusa e a tela LISTA a espécie; o fechar fica desabilitado e o mês NÃO fecha (segue OPEN).
 *  alternativo 1 (F10) — a pendência de lugar é LINK: leva à aba Pendientes filtrada por exceção de lugar.
 *  alternativo 2 — quem pediu não aprova: A pede, o aprovar dela fica travado; recarregada a tela, a trava SEGUE (F10: o estado e o `isRequester` vêm
 *                  do servidor, não de memória local) e o mês segue REOPENING. O 409 REOPEN_SAME_ACTOR do servidor é coberto nos testes do WF/attendance.
 *
 * Meses de 19xx sorteados por rodada (um mês CLOSED/REOPENING não some do attendance: os fatos são imutáveis) — assim cada caso nasce num mês virgem e a
 * contagem de pendências do alternativo 1 é exata. Não roda no CI (nenhum job sobe o attendance): projeto `chromium-admin`, stack isolada
 * (`docker compose -p <projeto>`). Variáveis: as de `presence-time.e2e.ts`, mais ATTENDANCE_API_URL (lê o estado).
 */
import { test, expect, type Page } from '@playwright/test';
import {
  cleanupStaffAndGroup, grantCell, loginAs, pollAuthz, safeSql, seedStaffInGroup, type MockUser,
} from './helpers/abac-stack-helper';
import { cleanupItinerary, seedItinerary, seedTitularAllocation, type ItinerarySeed } from './helpers/itinerary-db-helper';
import { ATTENDANCE_API_URL, semearOcorrenciaPendente } from './helpers/presence-review-seed';

const RUN = `${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
const mk = (nome: string): MockUser => ({ uid: `e2e-pp-${nome}-${RUN}`, email: `pp.${nome}.${RUN}@e2e.test`, role: 'recruiter', country: 'AR' });
const A = mk('a');
const B = mk('b');
const grupos: Record<string, string> = {};

const REVISION = '/admin/presencia/revision';
const COUNTRY = 'AR';

// Três meses distintos de 1900–1999, sorteados: 12*100 combinações, e a rodada não repete mês dentro dela.
const sorteio = new Set<string>();
function mesNovo(): { ym: string; period: string; mes: string; ano: string } {
  for (;;) {
    const ano = 1900 + Math.floor(Math.random() * 100);
    const mes = 1 + Math.floor(Math.random() * 12);
    const ym = `${ano}-${String(mes).padStart(2, '0')}`;
    if (sorteio.has(ym)) continue;
    sorteio.add(ym);
    return { ym, period: `${ym}-01`, mes: String(mes).padStart(2, '0'), ano: String(ano) };
  }
}
const FELIZ = mesNovo();
const COM_PENDENCIA = mesNovo();
const MESMO_ATOR = mesNovo();

let seed: ItinerarySeed;

/** Estado do período lido do attendance (`OPEN` sem evento, `CLOSED`, `REOPENING`): o efeito, não a tela. */
async function estadoDo(period: string): Promise<string> {
  const res = await fetch(`${ATTENDANCE_API_URL}/internal/v1/payroll/state?country=${COUNTRY}&period=${period}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { state: string }).state;
}

/** Entra na tela da revisão pelo menu e espera o painel do período. */
async function abrirPainel(page: Page, u: MockUser): Promise<void> {
  await loginAs(page, u);
  await page.locator(`a[href="${REVISION}"]`).first().click();
  await expect(page.getByTestId('presence-review-page')).toBeVisible();
  await page.getByTestId('presence-tab-period').click(); // F10: o Cierre del mes é aba própria
  await expect(page.getByTestId('period-panel')).toBeVisible();
}

/** Escolhe o mês como uma pessoa: clica no 1º segmento do campo (o mês), digita, Tab, digita o ano (<input type=month> do Chromium em en-US); confere o valor lido. */
async function escolherMes(page: Page, m: { ym: string; mes: string; ano: string }): Promise<void> {
  await page.getByTestId('period-month').click({ position: { x: 12, y: 20 } });
  await page.keyboard.type(m.mes);
  await page.keyboard.press('Tab');
  await page.keyboard.type(m.ano);
  await expect(page.getByTestId('period-month')).toHaveValue(m.ym);
}

test.describe('fechamento do período 126 — fecha, pendência segura, quem pediu não aprova @integration', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(180_000);
  test.use({ timezoneId: 'America/Argentina/Buenos_Aires', locale: 'en-US' });

  test.beforeAll(async ({ request }) => {
    seed = seedItinerary();
    seedTitularAllocation(seed);
    // 1 pendência de lugar (PLACE_PENDING) dentro do mês do alternativo 1; os outros dois meses ficam virgens.
    semearOcorrenciaPendente({ workerId: seed.titularWorkerId, slotId: seed.slotId, uid: `e2e-pp-worker-${RUN}`, onDate: `${COM_PENDENCIA.ym}-10` });
    const contas: Array<[string, MockUser, Array<[string, string]>]> = [
      ['a', A, [['presence_exception', 'review'], ['payroll_period', 'close'], ['payroll_period', 'reopen']]],
      ['b', B, [['presence_exception', 'review'], ['payroll_period', 'reopen']]],
    ];
    for (const [chave, u, celulas] of contas) {
      grupos[chave] = seedStaffInGroup({ uid: u.uid, email: u.email, groupName: `Pp126 ${chave} ${RUN}`, country: COUNTRY }).groupId;
      for (const [recurso, acao] of celulas) grantCell(grupos[chave], recurso, acao);
    }
    // O contrato de acesso tem cache no backend: espera as células chegarem ANTES de abrir a tela.
    await pollAuthz(request, A, (b) => b?.permissions?.includes('payroll_period:close') && b?.permissions?.includes('payroll_period:reopen'));
    await pollAuthz(request, B, (b) => b?.permissions?.includes('payroll_period:reopen'));
  });

  test.afterAll(() => {
    for (const [chave, u] of [['a', A], ['b', B]] as Array<[string, MockUser]>) cleanupStaffAndGroup(u.uid, grupos[chave] ?? '');
    safeSql(`DELETE FROM iam.permission_groups WHERE name LIKE 'Pp126 % ${RUN}'`);
    if (seed) cleanupItinerary(seed); // os fatos do attendance são imutáveis: não há o que apagar lá
  });

  test('feliz: A fecha o mês sem pendência, pede a reabertura (aprovar travado) e B aprova — o mês volta a OPEN', async ({ page, browser }) => {
    expect(await estadoDo(FELIZ.period)).toBe('OPEN');

    await abrirPainel(page, A);
    await escolherMes(page, FELIZ);
    await expect(page.getByTestId('period-close')).toBeEnabled();
    await page.getByTestId('period-close').click();
    await expect(page.getByTestId('period-closed')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('period-pending')).toHaveCount(0);
    expect(await estadoDo(FELIZ.period)).toBe('CLOSED');

    await page.getByTestId('period-reopen-request').click();
    await expect(page.getByTestId('period-reopen-waiting')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('period-reopen-approve')).toBeDisabled(); // quem pediu não aprova
    expect(await estadoDo(FELIZ.period)).toBe('REOPENING');

    const ctxB = await browser.newContext({ timezoneId: 'America/Argentina/Buenos_Aires', locale: 'en-US' });
    try {
      const pageB = await ctxB.newPage();
      await abrirPainel(pageB, B);
      await expect(pageB.getByTestId('period-close')).toHaveCount(0); // B não tem payroll_period:close: sem botão de fechar
      await escolherMes(pageB, FELIZ);
      await expect(pageB.getByTestId('period-reopen-approve')).toBeEnabled();
      await pageB.getByTestId('period-reopen-approve').click();
      await expect(pageB.getByTestId('period-reopened')).toBeVisible({ timeout: 20_000 });
    } finally {
      await ctxB.close();
    }
    expect(await estadoDo(FELIZ.period)).toBe('OPEN');
  });

  test('alternativo 1: com 1 pendência, fechar recusa, a tela lista a espécie e o mês NÃO fecha', async ({ page }) => {
    expect(await estadoDo(COM_PENDENCIA.period)).toBe('OPEN');

    await abrirPainel(page, A);
    await escolherMes(page, COM_PENDENCIA);
    await page.getByTestId('period-close').click();

    const lista = page.getByTestId('period-pending');
    await expect(lista).toBeVisible({ timeout: 20_000 });
    await expect(lista.getByTestId('period-pending-PLACE_PENDING')).toBeVisible();
    await expect(lista.getByTestId('period-pending-PLACE_PENDING').getByTestId('period-pending-link')).toContainText('1');
    await expect(lista.locator('li')).toHaveCount(1); // só a espécie PLACE_PENDING: o mês é virgem
    await expect(page.getByTestId('period-close')).toBeDisabled(); // com pendência listada, fechar não é oferecido
    await expect(page.getByTestId('period-closed')).toHaveCount(0);

    expect(await estadoDo(COM_PENDENCIA.period)).toBe('OPEN'); // o servidor recusou: nada fechou

    // F10: a espécie com tela própria é link — leva à aba Pendientes já filtrada por exceção de lugar.
    await lista.getByTestId('period-pending-PLACE_PENDING').getByTestId('period-pending-link').click();
    await expect(page.getByTestId('presence-tab-queue')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('presence-row').first()).toHaveAttribute('data-kind', 'EXCEPTION_PENDING', { timeout: 20_000 });
  });

  test('alternativo 2: quem pediu não aprova — travado pelo estado do SERVIDOR, mesmo depois de recarregar', async ({ page }) => {
    await abrirPainel(page, A);
    await escolherMes(page, MESMO_ATOR);
    await page.getByTestId('period-close').click();
    await expect(page.getByTestId('period-closed')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('period-reopen-request').click();
    await expect(page.getByTestId('period-reopen-waiting')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('period-reopen-approve')).toBeDisabled();
    expect(await estadoDo(MESMO_ATOR.period)).toBe('REOPENING');

    // Recarrega: nada de memória local — o estado (REOPENING, isRequester) volta do servidor e o aprovar segue travado.
    await page.reload();
    await page.getByTestId('presence-tab-period').click();
    await expect(page.getByTestId('period-panel')).toBeVisible();
    await escolherMes(page, MESMO_ATOR);
    await expect(page.getByTestId('period-reopen-requested')).toContainText('esperando otra persona', { timeout: 20_000 });
    await expect(page.getByTestId('period-reopen-approve')).toBeDisabled();
    await expect(page.getByTestId('period-reopen-own')).toBeVisible();
    await expect(page.getByTestId('period-reopened')).toHaveCount(0);
    expect(await estadoDo(MESMO_ATOR.period)).toBe('REOPENING'); // a reabertura não saiu
  });
});
