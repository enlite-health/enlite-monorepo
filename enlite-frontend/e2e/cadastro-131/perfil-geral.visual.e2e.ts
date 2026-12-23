/**
 * Spec 131 T018 — régua visual do perfil geral da prestadora (P08–P13), comportamento + pixel (`toHaveScreenshot` depois da asserção; baseline amd64 `*-linux.png`, T403).
 * Cada estado é um `test()` independente, com massa sintética própria ("W131 QA <estado>", ids fixos) semeada por `runSQL`.
 * Frontend real + API real + Postgres real: nenhum mock de dado. P13 só corta a rede do navegador (`context.setOffline`),
 * que não fabrica resposta. Nenhum canal real é tocado (a aba geral não envia mensagem).
 *
 * Fase 0: estes testes ficam VERMELHOS hoje, cada um pelo defeito da sua linha em `testes-visuais.md`, e ficam verdes
 * quando os consertos entram. As asserções são `expect.soft` quando a linha guarda mais de um defeito, para a falha listar todos.
 */
import { test, expect, type Page } from '@playwright/test';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { escolherNoCombo } from '../helpers/combobox';
import { gotoHomeInternally } from '../helpers/home-navigation-helper';
import { seed131, cleanup131, loginWorker131, masks131, expectMaskBudget131, type Seed131 } from './visual-131.helpers';

const idFor = (suffix: number): string => `00000000-0000-4131-8000-00000000${String(suffix).padStart(4, '0')}`;

function purge131(workerId: string): void {
  runSQL(`DELETE FROM worker_service_areas WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM worker_availability WHERE worker_id = '${workerId}'`);
  cleanup131(workerId);
}

interface Shape131 {
  /** colunas que ficam SEM valor. */
  omit?: Array<'knowledge_level' | 'title_certificate' | 'experience_types'>;
  /** valores de `experience_types` (os do catálogo do formulário). */
  experience?: string[];
}

/** 1 prestadora sintética com o cadastro completo, exceto o que `omit` tira. Base = `seed131` (dados pessoais + 4 documentos). */
function seedGeneral131(estado: string, suffix: number, shape: Shape131 = {}): Seed131 {
  const { omit = [], experience = ['adicciones', 'psicosis'] } = shape;
  purge131(idFor(suffix));
  const w = seed131(estado, suffix);
  const has = (c: NonNullable<Shape131['omit']>[number]): boolean => !omit.includes(c);
  const arr = (v: string[]): string => `ARRAY[${v.map((x) => `'${x}'`).join(',')}]::varchar[]`;
  runSQL(
    `UPDATE workers SET phone = '+54911${String(suffix).padStart(4, '0')}0000', ` +
      `knowledge_level = ${has('knowledge_level') ? `'BACHELOR'` : 'NULL'}, ` +
      `title_certificate = ${has('title_certificate') ? `'AT_CERT'` : 'NULL'}, ` +
      `experience_types = ${has('experience_types') ? arr(experience) : 'NULL'}, ` +
      `preferred_types = ${arr(['adicciones'])}, preferred_age_range = ${arr(['adults'])} WHERE id = '${w.workerId}'`,
  );
  runSQL(
    `UPDATE workers SET phone_verified_normalized = normalize_phone_ar(phone), phone_verified_at = NOW(), ` +
      `phone_verified_method = 'otp_whatsapp_template' WHERE id = '${w.workerId}'`,
  );
  runSQL(
    `INSERT INTO worker_service_areas (worker_id, country, address_line, latitude, longitude, radius_km, created_at, updated_at) ` +
      `VALUES ('${w.workerId}', 'AR', 'Av. Corrientes 1234, CABA', -34.6037, -58.3816, 20, NOW(), NOW())`,
  );
  runSQL(
    `INSERT INTO worker_availability (worker_id, day_of_week, start_time, end_time, timezone, created_at, updated_at) ` +
      `VALUES ('${w.workerId}', 1, '09:00', '17:00', 'America/Argentina/Buenos_Aires', NOW(), NOW())`,
  );
  return w;
}

const readColumn = (workerId: string, column: 'knowledge_level' | 'title_certificate'): string =>
  runSQL(`SELECT COALESCE(${column}, '<NULL>') FROM workers WHERE id = '${workerId}'`);

const bottomNav = (page: Page) =>
  page.locator('nav:visible').filter({ has: page.locator('a[href="/worker/profile"]') }).first();

/** Abre a aba geral e espera a hidratação (o nome semeado aparece no campo). */
async function openGeneral(page: Page, url = '/worker/profile?tab=general'): Promise<void> {
  await page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 });
  await expect(page.locator('#fullName')).toHaveValue('W131', { timeout: 20_000 });
}

const created: string[] = [];
test.afterEach(() => {
  while (created.length) purge131(created.pop() as string);
});
const track = (w: Seed131): Seed131 => {
  created.push(w.workerId);
  return w;
};

test.describe('Spec 131 — perfil geral da prestadora (390×844)', () => {
  test.setTimeout(120_000);

  test('P08 — perfil geral · campo focado vindo da home: foco, realce e rótulo igual ao da home', async ({ page }) => {
    const w = track(seedGeneral131('p08 campo focado', 1708, { omit: ['knowledge_level'] }));
    await loginWorker131(page, w);

    // F05 — o nome que a home mostra para o campo que falta (lido da tela, não do JSON)
    await gotoHomeInternally(page);
    const homeItem = page.getByTestId('missing-field-knowledge_level').first();
    await expect(homeItem, 'controle: a home lista o campo que falta').toBeVisible({ timeout: 30_000 });
    const homeLabel = (await homeItem.innerText()).trim();
    expect(homeLabel.length, 'controle: rótulo da home lido').toBeGreaterThan(0);

    await page.goto('/worker/profile?tab=general&focus=knowledgeLevel', { waitUntil: 'networkidle', timeout: 30_000 });
    const field = page.locator('#knowledgeLevel');
    await expect(field).toBeVisible({ timeout: 20_000 });

    const formLabel = (await page.locator('label[for="knowledgeLevel"]').first().innerText()).trim();
    expect.soft(formLabel, `F05: rótulo do formulário = rótulo da home ("${homeLabel}")`).toBe(homeLabel);

    // F04 — realce (anel ou sombra) enquanto dura, e foco de teclado no campo
    const highlighted = await field.evaluate((el) => /\bring-/.test(el.className) || getComputedStyle(el).boxShadow !== 'none');
    expect.soft(highlighted, 'F04: o campo tem realce').toBe(true);
    await expect.soft(field, 'F04: o campo recebe o foco').toBeFocused({ timeout: 5_000 });

    await expectMaskBudget131(page, 'P08');
    await expect(page).toHaveScreenshot('p08.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P09 — perfil geral · tipos com 2 marcados, fechado: texto "reemplaza las demás" e os 2 nomes no gatilho', async ({ page }) => {
    const w = track(seedGeneral131('p09 tipos marcados', 1709, { experience: ['adicciones', 'psicosis'] }));
    await loginWorker131(page, w);
    await openGeneral(page);

    const trigger = page.locator('#experience-types-combobox');
    await expect(trigger, 'controle: o gatilho do campo existe').toBeVisible();
    await expect(page.locator('#experienceTypes [role="listbox"]'), 'controle: combo fechado').toHaveCount(0);

    // F11 — a exclusividade da opção "sem experiência" é dita sob o rótulo
    await expect.soft(page.locator('#experienceTypes').getByText(/reemplaza las demás/i), 'F11: texto de apoio').toBeVisible({ timeout: 3_000 });

    // F12 — o gatilho lista os nomes, não conta
    const triggerText = (await trigger.innerText()).trim();
    expect.soft(triggerText, 'F12: gatilho mostra os 2 nomes').toBe('Adicciones, Psicosis');
    expect.soft(triggerText, 'F12: gatilho não conta').not.toMatch(/seleccionados/i);

    await page.locator('#experienceTypes').scrollIntoViewIfNeeded(); // a foto mostra o campo, não o topo do formulário
    await expectMaskBudget131(page, 'P09');
    await expect(page).toHaveScreenshot('p09.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P10 — perfil geral · tipos aberto perto do rodapé: o painel não cruza a barra inferior', async ({ page }) => {
    const w = track(seedGeneral131('p10 tipos aberto', 1710));
    await loginWorker131(page, w);
    await openGeneral(page);

    const trigger = page.locator('#experience-types-combobox');
    const nav = bottomNav(page);
    await expect(nav, 'controle: a barra inferior está visível').toBeVisible();
    const navTop = (await nav.boundingBox())!.y;
    expect(navTop, 'controle: a barra fixa cobre o pé da janela (844 - 64)').toBeGreaterThan(700);

    // Posiciona o gatilho a ~510 px do topo: com a regra atual (painel abre para baixo se sobram >= 320 px) o painel passa de 780.
    const bottomAfter = await trigger.evaluate((el) => {
      let scroller: Element | null = el.parentElement;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /(auto|scroll)/.test(getComputedStyle(scroller).overflowY))) {
        scroller = scroller.parentElement;
      }
      const target = 510;
      const delta = el.getBoundingClientRect().bottom - target;
      if (scroller) scroller.scrollTop += delta;
      else window.scrollBy(0, delta);
      return el.getBoundingClientRect().bottom;
    });
    expect(Math.abs(bottomAfter - 510), 'controle: o gatilho ficou a ~510 px do topo').toBeLessThan(12);

    await trigger.click();
    const panel = page.getByRole('listbox').first().locator('xpath=..');
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.height, 'controle: o painel tem altura medida').toBeGreaterThan(100);
    expect(box.y + box.height, `F12: painel (fundo ${Math.round(box.y + box.height)}) não passa do topo da barra (${Math.round(navTop)})`).toBeLessThanOrEqual(navTop + 0.5);

    await expectMaskBudget131(page, 'P10');
    await expect(page).toHaveScreenshot('p10.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P11 — perfil geral · pt-BR, listas abertas: nenhum rótulo em espanhol', async ({ page }) => {
    const w = track(seedGeneral131('p11 pt-BR', 1711));
    await loginWorker131(page, w, 'pt-BR');
    await openGeneral(page);

    const spanish = /Acompañante|Enfermera\(o\)|Kinesióloga\(o\)|Secundario|Posgrado|Maestría|Doctorado|Trastorno|Adicciones|Psicosis/;
    const found: string[] = [];
    let total = 0;
    for (const id of ['#profession', '#knowledgeLevel', '#preferred-types-combobox']) {
      const trigger = page.locator(id);
      await trigger.click();
      const options = await page.getByRole('option').allInnerTexts();
      total += options.length;
      for (const o of options) if (spanish.test(o)) found.push(`${id}: ${o.trim()}`);
      await trigger.click();
    }
    expect(total, 'controle: as 3 listas foram lidas (>= 20 opções)').toBeGreaterThanOrEqual(20);
    expect(found, 'F17: opções em espanhol com o app em pt-BR').toEqual([]);

    // estado fotografado: lista de tipos aberta, em pt-BR (a matriz pede "tipos aberto")
    await page.locator('#preferred-types-combobox').click();
    await expect(page.getByRole('listbox').first(), 'controle: a lista de tipos está aberta para a foto').toBeVisible();
    await expectMaskBudget131(page, 'P11');
    await expect(page).toHaveScreenshot('p11.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P12 — perfil geral · digitou sem sair do campo: grava sozinho, mostra "Guardado", sem borda de alerta', async ({ page }) => {
    const w = track(seedGeneral131('p12 digitou', 1712, { omit: ['title_certificate'] }));
    await loginWorker131(page, w);
    await openGeneral(page);
    expect(readColumn(w.workerId, 'title_certificate'), 'controle: começa vazio no banco').toBe('<NULL>');

    const field = page.locator('#professionalLicense');
    await field.click();
    await page.keyboard.type('MP131', { delay: 40 }); // gesto humano; nenhum blur depois

    // F02 — grava depois de ~1,5 s parado, sem tirar o foco
    await expect(field, 'controle: o campo continua focado (sem blur)').toBeFocused();
    await page.waitForTimeout(4_000); // debounce de 1,5 s + a ida à API; o campo segue focado
    expect.soft(readColumn(w.workerId, 'title_certificate'), 'F02: valor no banco sem blur').toBe('MP131');

    // F02 — status visível
    await expect.soft(page.getByText('Guardado', { exact: true }), 'F02: status "Guardado"').toBeVisible({ timeout: 3_000 });

    // F13 — salvar não pinta a borda de alerta (vermelha) no campo
    const red = await field.evaluate((el) => {
      const probe = (c: string): boolean => {
        const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        return !!m && Number(m[1]) > 180 && Number(m[2]) < 110 && Number(m[3]) < 110;
      };
      let node: Element | null = el;
      for (let i = 0; i < 2 && node; i++, node = node.parentElement) {
        const cs = getComputedStyle(node);
        if (probe(cs.borderColor) || probe(cs.outlineColor) || probe(cs.boxShadow)) return true;
      }
      return false;
    });
    expect.soft(red, 'F13: sem borda vermelha depois de salvar').toBe(false);

    // o toast de sucesso (3 s) é transitório: no CI ainda estava no topo quando o print saiu
    await expect(page.getByTestId('toast-success'), 'o toast "guardada con éxito" some antes do pixel').toBeHidden({ timeout: 10_000 });
    await page.getByTestId('autosave-status').scrollIntoViewIfNeeded(); // o status mora no pé do formulário
    await expectMaskBudget131(page, 'P12');
    await expect(page).toHaveScreenshot('p12.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P13 — perfil geral · offline, falhou: mensagem em espanhol, borda de erro e reenvio ao voltar a rede', async ({ page, context }) => {
    const w = track(seedGeneral131('p13 offline', 1713, { omit: ['knowledge_level'] }));
    await loginWorker131(page, w);
    await openGeneral(page);
    expect(readColumn(w.workerId, 'knowledge_level'), 'controle: começa vazio no banco').toBe('<NULL>');

    await context.setOffline(true);
    await escolherNoCombo(page, page.locator('#knowledgeLevel'), 'Licenciatura'); // BACHELOR

    // F01 — mensagem em espanhol (hoje: "Failed to fetch") e borda de erro (F13)
    // O erro de salvamento aparece (controle positivo do negativo abaixo: o toast dura 3 s hoje, então lê-se o texto já na 1ª aparição)
    const saveError = page.getByText(/No pudimos guardar|Failed to fetch|Error al guardar/).first();
    await expect(saveError, 'controle: o app mostra algum erro de salvamento').toBeVisible({ timeout: 5_000 });
    expect.soft(await saveError.innerText(), 'F01: mensagem em espanhol, sem o erro técnico do navegador').toMatch(/No pudimos guardar/);
    expect.soft(await page.locator('form [aria-invalid="true"]').count(), 'F13: campo com borda de erro').toBeGreaterThanOrEqual(1);

    await expectMaskBudget131(page, 'P13');
    await expect(page).toHaveScreenshot('p13.png', { animations: 'disabled', mask: masks131(page) });

    // F01 — a rede volta e o valor é reenviado sozinho (sem mexer no campo)
    await context.setOffline(false);
    await expect
      .poll(() => readColumn(w.workerId, 'knowledge_level'), { timeout: 10_000, message: 'F01: reenvio automático grava no banco' })
      .toBe('BACHELOR');
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('#knowledgeLevel')).toContainText('Licenciatura');
  });
});
