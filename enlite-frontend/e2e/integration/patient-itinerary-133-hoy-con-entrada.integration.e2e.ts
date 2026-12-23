/**
 * patient-itinerary-133-hoy-con-entrada.integration.e2e.ts @integration @regression — spec 133 C4: pedido de substituição por dias que inclui HOJE,
 * feito pelo operador na tela "Nueva sustitución". Tela, API e Postgres reais; só a auth é simulada (`loginAs`) e o attendance, que é outro serviço,
 * é um stub HTTP local (`attendance-stub.ts`). Régua humana: `click` e teclado, zero `fill`.
 *
 * Side-effect outbound: criar o pedido só escreve em Postgres; mesmo assim cada teste exige que a página não peça host de canal real.
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { mockAdminUserFor, useLancamentoStaff, LANCAMENTO_VIEWPORT_ES_AR } from '../helpers/lancamento-e2e-helper';
import { loginAs } from '../helpers/abac-stack-helper';
import { openItineraryTab, openSubstitutions, openUpcomingDays } from '../helpers/itinerario-aba-e2e-helper';
import { CADEIA_FORBIDDEN_HOSTS } from '../helpers/cadeia-completa-e2e-helper';
import { sqlComVars } from '../helpers/sql-com-vars';
import {
  abrirNuevaSustitucion, confirmarPedido, diaDaSemana, hojeDoBanco, paso1QuienNoViene, paso2PorCuantoTiempo, paso3Nadie, paso4Motivo, siguiente, somaDias,
} from '../helpers/itinerario-069-flow-helper';
import { semearTitularSegQuaSex, type Cenario } from '../helpers/itinerario-069-seed-helper';
import { openAttendanceStub } from '../helpers/attendance-stub';

const STAFF = mockAdminUserFor('itinerario-133-hoy');

const TEXTOS = {
  es: {
    recusa: 'Ya hay una entrada registrada en ese turno de hoy. No se puede cargar la falta.',
    aviso: 'La falta quedó cargada, pero no pudimos verificar si ya había una entrada registrada hoy. Revisalo en el control de asistencia.',
  },
  'pt-BR': {
    recusa: 'Já há uma entrada registrada nesse turno de hoje. Não é possível lançar a falta.',
    aviso: 'A falta foi lançada, mas não foi possível conferir se já havia uma entrada registrada hoje. Verifique no controle de presença.',
  },
} as const;
type Idioma = keyof typeof TEXTOS;
const IDIOMAS = Object.keys(TEXTOS) as Idioma[];

/** O titular atende hoje, daqui a 2 e daqui a 4 dias (toda semana): o cenário vale em qualquer dia em que a suíte rode. */
function semear(request: APIRequestContext, hoje: string): Promise<Cenario> {
  const dow = diaDaSemana(hoje);
  return semearTitularSegQuaSex(request, {
    schedule: [0, 2, 4].map((n) => ({ dayOfWeek: (dow + n) % 7, startTime: '08:00', durationMinutes: 240 })),
  });
}

/** `[pedidos, ausências abertas]` gravados para o serviço. */
const gravados = (serviceId: string): string =>
  sqlComVars(
    `SELECT (SELECT count(*) FROM patient_itinerary_substitution_request WHERE contracted_service_id = :'s'::uuid) || '|' ||
            (SELECT coalesce(string_agg(b.on_date::text, ',' ORDER BY b.on_date), '') FROM patient_itinerary_absence b
               JOIN patient_itinerary_substitution_request r ON r.id = b.request_id
              WHERE r.contracted_service_id = :'s'::uuid AND b.cancelled_at IS NULL)`,
    { s: serviceId },
  );

/** O operador pede a falta de `desde` a `hasta`, sem substituto, até o resumo do passo 4. */
async function preencherPedido(page: Page, m: Cenario, desde: string, hasta: string, lng: Idioma = 'es'): Promise<string> {
  await loginAs(page, STAFF);
  await openItineraryTab(page, m.patientId, lng);
  await openUpcomingDays(page, m.serviceId);
  await abrirNuevaSustitucion(page);
  await paso1QuienNoViene(page, m.titular);
  const cuenta = await paso2PorCuantoTiempo(page, 'DAYS', desde, hasta);
  await siguiente(page);
  await paso3Nadie(page);
  await siguiente(page);
  await paso4Motivo(page, 'OTHER');
  return cuenta;
}

test.describe('patient-itinerary-133: substituição que inclui hoje × entrada registrada @integration @regression', () => {
  test.use({ ...LANCAMENTO_VIEWPORT_ES_AR, deviceScaleFactor: 1 });
  test.describe.configure({ mode: 'serial' }); // o stub ocupa uma porta fixa: um teste por vez
  test.setTimeout(180_000);
  useLancamentoStaff(STAFF, 'E2E Itinerario 133 Hoy');

  let proibidos: string[];
  test.beforeEach(({ page }) => {
    proibidos = [];
    page.on('request', (r) => {
      const host = new URL(r.url()).hostname;
      if (CADEIA_FORBIDDEN_HOSTS.test(host)) proibidos.push(host);
    });
  });
  test.afterEach(() => expect(proibidos, 'nenhum host de canal real pedido pela página').toEqual([]));

  for (const lng of IDIOMAS) {
    test(`hoje COM entrada registrada (${lng}): mostra a recusa do 409 e não grava nada`, async ({ page, request }, testInfo) => {
      const hoje = hojeDoBanco();
      const m = await semear(request, hoje);
      const attendance = await openAttendanceStub('OPEN');
      try {
        await preencherPedido(page, m, hoje, somaDias(hoje, 2), lng);
        const resp = await confirmarPedido(page);
        expect([resp.status(), ((await resp.json()) as { code?: string }).code]).toEqual([409, 'CHECK_IN_ALREADY_REGISTERED']);
        expect(attendance.asked).toHaveLength(1); // só o turno de hoje, não o de daqui a 2 dias

        const erro = page.getByTestId('substitucion-error');
        await expect(erro).toHaveText(TEXTOS[lng].recusa);
        await expect(page.getByTestId('substitucion-flujo')).toBeVisible();
        await erro.scrollIntoViewIfNeeded();
        await testInfo.attach(`recusa-409-${lng}`, { body: await page.screenshot({ animations: 'disabled', caret: 'hide' }), contentType: 'image/png' });
        await expect(erro).toHaveScreenshot(`hoy-con-entrada-${lng}.png`, { maxDiffPixelRatio: 0.05 });

        expect(gravados(m.serviceId)).toBe('0|');
      } finally {
        await attendance.close();
        m.seed.cleanup();
      }
    });

    test(`attendance SEM resposta (${lng}): grava e avisa que a entrada de hoje não foi conferida`, async ({ page, request }, testInfo) => {
      const hoje = hojeDoBanco();
      const m = await semear(request, hoje); // nenhum stub aberto: a conexão da API é recusada
      try {
        await preencherPedido(page, m, hoje, hoje, lng);
        const resp = await confirmarPedido(page);
        expect(resp.status()).toBe(201);

        await expect(page.getByTestId('substitucion-flujo')).toHaveCount(0, { timeout: 15_000 });
        const aviso = page.getByTestId('itinerario-presenca-nao-conferida');
        await expect(aviso).toHaveText(TEXTOS[lng].aviso);
        await aviso.scrollIntoViewIfNeeded();
        await testInfo.attach(`aviso-sem-resposta-${lng}`, { body: await page.screenshot({ animations: 'disabled', caret: 'hide' }), contentType: 'image/png' });
        await expect(aviso).toHaveScreenshot(`hoy-sin-verificar-${lng}.png`, { maxDiffPixelRatio: 0.05 });

        expect(gravados(m.serviceId)).toBe(`1|${hoje}`);
      } finally {
        m.seed.cleanup();
      }
    });
  }

  test('hoje SEM entrada: segue até o sucesso, com o pedido na lista e sem aviso', async ({ page, request }, testInfo) => {
    const hoje = hojeDoBanco();
    const m = await semear(request, hoje);
    const attendance = await openAttendanceStub('NONE');
    try {
      await preencherPedido(page, m, hoje, hoje);
      const resp = await confirmarPedido(page);
      expect(resp.status()).toBe(201);
      expect(attendance.asked).toHaveLength(1);
      const { requestId } = ((await resp.json()) as { data: { requestId: string } }).data;

      await expect(page.getByTestId('substitucion-flujo')).toHaveCount(0, { timeout: 15_000 });
      await openSubstitutions(page, m.serviceId);
      const linha = page.getByTestId(`sustitucion-${requestId}`);
      await expect(linha).toContainText('1 turno');
      await expect(page.getByTestId('itinerario-presenca-nao-conferida')).toHaveCount(0);
      await linha.scrollIntoViewIfNeeded();
      await testInfo.attach('hoje-sem-entrada', { body: await page.screenshot({ animations: 'disabled', caret: 'hide' }), contentType: 'image/png' });
      expect(gravados(m.serviceId)).toBe(`1|${hoje}`);
    } finally {
      await attendance.close();
      m.seed.cleanup();
    }
  });

  test('só datas futuras: grava sem perguntar nada ao attendance e sem aviso', async ({ page, request }, testInfo) => {
    const hoje = hojeDoBanco();
    const m = await semear(request, hoje);
    const attendance = await openAttendanceStub('OPEN'); // se a API perguntasse, recusaria
    try {
      const [desde, hasta] = [somaDias(hoje, 2), somaDias(hoje, 4)];
      await preencherPedido(page, m, desde, hasta);
      const resp = await confirmarPedido(page);
      expect(resp.status()).toBe(201);
      expect(attendance.asked).toEqual([]);
      const { requestId } = ((await resp.json()) as { data: { requestId: string } }).data;

      await expect(page.getByTestId('substitucion-flujo')).toHaveCount(0, { timeout: 15_000 });
      await openSubstitutions(page, m.serviceId);
      const linha = page.getByTestId(`sustitucion-${requestId}`);
      await expect(linha).toContainText('2 turnos');
      await expect(page.getByTestId('itinerario-presenca-nao-conferida')).toHaveCount(0);
      await linha.scrollIntoViewIfNeeded();
      await testInfo.attach('so-datas-futuras', { body: await page.screenshot({ animations: 'disabled', caret: 'hide' }), contentType: 'image/png' });
      expect(gravados(m.serviceId)).toBe(`1|${desde},${hasta}`);
    } finally {
      await attendance.close();
      m.seed.cleanup();
    }
  });
});
