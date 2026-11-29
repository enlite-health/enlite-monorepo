/**
 * F4A (change reporte-diario-pendente-om-cifra, D842) — a "lista de sinais" da escala OM no editor do PTI, por um HUMANO contra o stack REAL
 * (frontend + API + Postgres), SEM interceptar dado na rede (este arquivo não intercepta rota nenhuma; o login usa o helper de auth do mock do stack).
 * Régua humana (memória `e2e-humano-nao-e-fill`): click + `keyboard.type` e valor lido da TELA; o banco confirma depois.
 *
 * Stack: engine ABAC LIGADO (as recusas por célula são a prova da alt 2): API com `PERMISSION_ENGINE_ENABLED=true`, `PERMISSION_ENFORCED_ROUTES=admin.patients`
 * e o marcador de rollout; cada staff é um grupo com EXATAMENTE as células pedidas (`helpers/pti-lista-sinais.ts`). Terminologia: release sintético
 * corrente com 1 stem de código REAL `6A23`; o catálogo (587/589) vem do banco: nele a 6A23 liga 1 objetivo OM (+ 1 atividade OM) do serviço AT.
 * Rótulos: "Señal de prueba A/B/C" — nenhum texto clínico real.
 *
 *   1. feliz: Nuevo → AT → CID 6A23 → objetivo OM → atividade → digita 2 sinais → salvar → a visão mostra os 2 e o GET do painel traz os 2;
 *   2. alt 1: sinal repetido e sinal vazio → mensagem visível, salvar travado e NENHUMA versão criada (contagem antes = depois);
 *   3. alt 2: staff com a célula do projeto mas SEM `patient_clinical:create` → a mensagem do 403 aparece e nada é gravado;
 *   4. alt 3: editar a vigente (minor) e trocar a lista → a minor nova mostra a lista nova e a versão anterior continua com a antiga.
 */
import { test, expect, type Page } from '@playwright/test';
import { seedActivatablePatient, runSQL } from '../helpers/patient-detail-c-helper';
import { loginComoStaffMock } from '../helpers/login-mock-staff';
import { escolherNoCombo } from '../helpers/combobox';
import { travarReleaseCorrente, semearRelease, restaurarRelease } from '../helpers/catalogo-cid-091-seed';
import { SERVICO_AT, escolherServico, escolherDiagnostico, marcar } from '../helpers/pti-cascata-091';
import {
  CELULAS_COMPLETAS, CELULAS_SEM_CLINICA_CREATE, CID_OM, adicionarSinal, apagarStaff, contagens, digitar, omPrefixo, planoOm, semearStaff, type StaffSemeado,
} from '../helpers/pti-lista-sinais';

const RELEASE = 'E2E4A-PTI';
const URI_BASE = 'test://e2e4apti';
const TITULO = 'Trastorno sintetico lista de senales 4A';
const URI = `${URI_BASE}/${CID_OM}`;
const SENAL_A = 'Señal de prueba A';
const SENAL_B = 'Señal de prueba B';
const SENAL_C = 'Señal de prueba C';

type Paciente = { patientId: string; addressId: string };

function semearPaciente(faixa: number): Paciente {
  const seed = seedActivatablePatient(faixa, { withDiagnosis: false }); // o humano escolhe o CID pela busca
  runSQL(`INSERT INTO patient_contracted_services (patient_id, service_code, weekly_hours, address_id, created_by, updated_by) VALUES ('${seed.patientId}', 'AT', 10, '${seed.addressId}', 'e2e-pti4a', 'e2e-pti4a')`);
  return seed;
}

async function entrar(page: Page, staff: StaffSemeado): Promise<void> {
  await loginComoStaffMock(page, staff.user, 'E2E Pti4a');
}

async function abrirPaciente(page: Page, patientId: string): Promise<void> {
  await page.goto(`/admin/patients/${patientId}`);
  await expect(page.getByTestId('projeto-terapeutico-card')).toBeVisible({ timeout: 30_000 });
}

/** Abre o "Nuevo", escolhe o serviço pelo rótulo e o diagnóstico pela busca digitada (o stem sintético tem o código REAL da categoria OM). */
async function abrirNuevo(page: Page, staff: StaffSemeado, patientId: string): Promise<void> {
  await entrar(page, staff);
  await abrirPaciente(page, patientId);
  await expect(page.getByTestId('tp-new-btn')).toBeEnabled();
  await page.getByTestId('tp-new-btn').click();
  await expect(page.getByTestId('therapeutic-project-form')).toBeVisible({ timeout: 15_000 });
  await escolherServico(page, SERVICO_AT);
  await escolherDiagnostico(page, TITULO, 'lista de senales');
}

async function preencherRestoEDatas(page: Page): Promise<void> {
  await escolherNoCombo(page, page.getByTestId('tp-modality'), 'Presencial');
  expect(await digitar(page, page.locator('#tp-clinicalContext'), 'Sintesis clinica de prueba 4A')).toBe('Sintesis clinica de prueba 4A');
  expect(await digitar(page, page.locator('#tp-generalObjective'), 'Objetivo general de prueba 4A')).toBe('Objetivo general de prueba 4A');
  await page.locator('#tp-startDate').click();
  await page.keyboard.type('09012026');
  await page.locator('#tp-endDate').click();
  await page.keyboard.type('12312026');
  await expect(page.locator('#tp-endDate')).toHaveValue('2026-12-31');
}

const ehPostDaVersao = (r: { request(): { method(): string }; url(): string }): boolean => r.request().method() === 'POST' && /\/therapeutic-projects$/.test(r.url());
const ehListaDoPainel = (r: { request(): { method(): string }; url(): string }): boolean => r.request().method() === 'GET' && /\/therapeutic-projects$/.test(r.url());

test.use({ viewport: { width: 1600, height: 1000 } });

test.describe('lista de sinais da OM no PTI (F4A, job group-simulation: engine ABAC ligado): um HUMANO escreve os sinais no editor e o painel os lê @integration', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(300_000);

  let soltarLock: () => void = () => undefined;
  let releaseAnterior = '';
  let completa: StaffSemeado;
  let semCreate: StaffSemeado;
  let pacienteA: Paciente; // feliz + alt 3
  let pacienteB: Paciente; // alt 1
  let pacienteC: Paciente; // alt 2
  let plano: ReturnType<typeof planoOm>;
  let versaoV10 = '';

  test.beforeAll(async () => {
    soltarLock = await travarReleaseCorrente();
    try {
      restaurarRelease(RELEASE, ''); // sobra de rodada interrompida (sem reativar nada)
      releaseAnterior = semearRelease(RELEASE, URI_BASE, [{ code: CID_OM, title: TITULO }]);
      plano = planoOm('AT');
      // controle de não-vacuidade: a categoria tem o objetivo OM e objetivos de botões (o campo só pode nascer no OM)
      expect(Number(runSQL(`SELECT count(*) FROM therapeutic_objective_icd_categories l JOIN therapeutic_specific_objectives o ON o.id = l.objective_id WHERE o.service_code = 'AT' AND o.active AND l.category_code = '${CID_OM}' AND o.daily_scale_code <> 'OM'`))).toBeGreaterThan(0);
      completa = semearStaff('completa', CELULAS_COMPLETAS);
      semCreate = semearStaff('sem-create', CELULAS_SEM_CLINICA_CREATE);
      [pacienteA, pacienteB, pacienteC] = [semearPaciente(774000), semearPaciente(775000), semearPaciente(776000)];
    } catch (e) {
      soltarLock();
      throw e;
    }
  });

  test.afterAll(() => {
    try {
      // A versão é IMUTÁVEL (trigger): só sai por CASCADE do paciente — apagar o PACIENTE primeiro.
      for (const p of [pacienteA, pacienteB, pacienteC]) {
        if (!p) continue;
        runSQL(`DELETE FROM patients WHERE id = '${p.patientId}'`);
        runSQL(`DELETE FROM patient_contracted_services WHERE patient_id = '${p.patientId}'`);
        runSQL(`DELETE FROM patient_addresses WHERE patient_id = '${p.patientId}'`);
      }
      restaurarRelease(RELEASE, releaseAnterior);
      apagarStaff(completa);
      apagarStaff(semCreate);
    } finally {
      soltarLock();
    }
  });

  test('lista de sinais — feliz: Nuevo → AT → CID da OM → objetivo OM → atividade → 2 sinais → salvar; a visão mostra os 2 e o GET do painel traz os 2', async ({ page }) => {
    const prefixo = omPrefixo('objective', URI, plano.objetivo.id);
    await abrirNuevo(page, completa, pacienteA.patientId);
    await expect(page.getByTestId(`tp-block-${URI}`)).toBeVisible();

    // O campo só nasce com o objetivo OM MARCADO — antes dele e sob qualquer objetivo de botões não há campo nenhum.
    await expect(page.getByTestId(`om-signals-${prefixo}`)).toHaveCount(0);
    await marcar(page, `tp-obj-${URI}-${plano.objetivo.id}`);
    await expect(page.getByTestId(`om-signals-${prefixo}`)).toBeVisible();
    expect(await page.locator('[data-testid^="om-signals-objective-"]').count()).toBe(1); // um só campo: o dos objetivos de botões não existe

    expect(await adicionarSinal(page, prefixo, 0, SENAL_A)).toBe(SENAL_A);
    expect(await adicionarSinal(page, prefixo, 1, SENAL_B)).toBe(SENAL_B);
    await marcar(page, `tp-act-${URI}-${plano.objetivo.id}-${plano.atividade.id}`);
    await preencherRestoEDatas(page);
    await expect(page.getByTestId('tp-save')).toBeEnabled();

    const criada = page.waitForResponse(ehPostDaVersao);
    const lista = page.waitForResponse(ehListaDoPainel);
    await page.getByTestId('tp-save').click();
    const resp = await criada;
    expect(resp.status(), await resp.text()).toBe(201);
    const body = (await resp.json()) as { data: { id: string; version: string } };
    expect(body.data.version).toBe('V.1.0');
    versaoV10 = body.data.id;
    // o que o navegador MANDOU: a lista do item OM, na ordem escrita
    expect((resp.request().postDataJSON() as { version: { omSignals: unknown } }).version.omSignals).toEqual([{ itemKind: 'objective', itemId: plano.objetivo.id, labels: [SENAL_A, SENAL_B] }]);
    // o GET do painel (releitura da lista após salvar) traz os 2 sinais decifrados
    const lido = (await (await lista).json()) as { data: { versions: Array<{ id: string; omSignals: Array<{ itemId: string; labels: string[] }> | null }> } };
    expect(lido.data.versions.find((v) => v.id === body.data.id)?.omSignals).toEqual([{ itemKind: 'objective', itemId: plano.objetivo.id, labels: [SENAL_A, SENAL_B] }]);

    await page.getByTestId('therapeutic-project-close').click();
    await expect(page.getByTestId('therapeutic-project-drawer')).toHaveCount(0);
    await page.getByTestId(`tp-view-${body.data.id}`).click();
    const drawer = page.getByTestId('therapeutic-project-drawer');
    await expect(drawer).toHaveAttribute('data-mode', 'view');
    const item = drawer.getByTestId(`tpv-om-item-${plano.objetivo.id}`);
    await expect(item).toBeVisible();
    expect((await item.getByRole('listitem').allTextContents())).toEqual([SENAL_A, SENAL_B]); // valor LIDO da tela

    // O banco só confirma: 2 linhas, a coluna guarda ciphertext (≠ texto digitado), nada em claro.
    const linhas = runSQL(`SELECT position || '|' || label_encrypted FROM therapeutic_project_om_options WHERE pti_version_id = '${body.data.id}' ORDER BY position`).split('\n');
    expect(linhas).toHaveLength(2);
    for (const linha of linhas) {
      expect(linha).not.toContain(SENAL_A);
      expect(linha).not.toContain(SENAL_B);
    }
    expect(contagens(pacienteA.patientId)).toEqual({ versoes: 1, linhasDeLista: 2 });
  });

  test('lista de sinais — alt 1: sinal repetido e sinal vazio → mensagem visível, "salvar" travado e nenhuma versão criada', async ({ page }) => {
    const prefixo = omPrefixo('objective', URI, plano.objetivo.id);
    const antes = contagens(pacienteB.patientId);
    const posts: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/therapeutic-projects$/.test(r.url())) posts.push(r.url()); });
    await abrirNuevo(page, completa, pacienteB.patientId);
    await marcar(page, `tp-obj-${URI}-${plano.objetivo.id}`);
    await marcar(page, `tp-act-${URI}-${plano.objetivo.id}-${plano.atividade.id}`);
    await preencherRestoEDatas(page);
    expect(await adicionarSinal(page, prefixo, 0, SENAL_A)).toBe(SENAL_A);
    await expect(page.getByTestId('tp-save')).toBeEnabled(); // controle positivo: com UM sinal válido o salvar está liberado

    // linha vazia: mensagem e salvar travado
    await page.getByTestId(`om-signal-add-${prefixo}`).click();
    await expect(page.getByTestId(`om-signals-error-${prefixo}`)).toContainText('señal vacía');
    await expect(page.getByTestId('tp-save')).toBeDisabled();
    // mesma señal com outra caixa/acento: repetido
    expect(await digitar(page, page.getByTestId(`om-signal-${prefixo}-1`), 'SEÑAL DE PRUEBA A')).toBe('SEÑAL DE PRUEBA A');
    await expect(page.getByTestId(`om-signals-error-${prefixo}`)).toContainText('repetida');
    await expect(page.getByTestId('tp-save')).toBeDisabled();

    expect(posts).toEqual([]); // nada foi enviado
    expect(contagens(pacienteB.patientId)).toEqual(antes); // contagem antes = depois
    // corrigir libera (o bloqueio era pelo sinal, não pelo formulário)
    await digitar(page, page.getByTestId(`om-signal-${prefixo}-1`), ' extra', { limpar: false });
    await expect(page.getByTestId(`om-signals-error-${prefixo}`)).toHaveCount(0);
    await expect(page.getByTestId('tp-save')).toBeEnabled();
  });

  test('lista de sinais — alt 2: staff com a célula do projeto mas SEM patient_clinical:create → a mensagem do 403 aparece e nada é gravado', async ({ page }) => {
    const prefixo = omPrefixo('objective', URI, plano.objetivo.id);
    const antes = contagens(pacienteC.patientId);
    await abrirNuevo(page, semCreate, pacienteC.patientId);
    await marcar(page, `tp-obj-${URI}-${plano.objetivo.id}`);
    await marcar(page, `tp-act-${URI}-${plano.objetivo.id}-${plano.atividade.id}`);
    expect(await adicionarSinal(page, prefixo, 0, SENAL_A)).toBe(SENAL_A);
    await preencherRestoEDatas(page);
    await expect(page.getByTestId('tp-save')).toBeEnabled(); // o painel não esconde: quem recusa é o servidor

    const recusada = page.waitForResponse(ehPostDaVersao);
    await page.getByTestId('tp-save').click();
    const resp = await recusada;
    expect(resp.status()).toBe(403);
    expect(((await resp.json()) as { details?: { cell?: string } }).details?.cell).toBe('patient_clinical:create');
    await expect(page.getByTestId('tp-form-error')).toContainText('No tenés permiso para escribir el proyecto terapéutico');
    expect(contagens(pacienteC.patientId)).toEqual(antes); // nada gravado
  });

  test('lista de sinais — alt 3: editar a vigente (minor) e trocar a lista → a minor nova mostra a nova e a versão anterior continua com a antiga', async ({ page }) => {
    expect(versaoV10).not.toBe(''); // depende do caso feliz (serial)
    const prefixo = omPrefixo('objective', URI, plano.objetivo.id);
    await entrar(page, completa);
    await abrirPaciente(page, pacienteA.patientId);
    await page.getByTestId('tp-edit-btn').click();
    await expect(page.getByTestId('therapeutic-project-form')).toBeVisible({ timeout: 15_000 });

    // pré-preenchimento: a lista da origem aparece no item OM do plano congelado (a escala vem da cascata do servidor)
    await expect(page.getByTestId(`om-signals-${prefixo}`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId(`om-signal-${prefixo}-0`)).toHaveValue(SENAL_A);
    await expect(page.getByTestId(`om-signal-${prefixo}-1`)).toHaveValue(SENAL_B);
    // trocar a primeira por C (seleciona o texto e digita por cima)
    expect(await digitar(page, page.getByTestId(`om-signal-${prefixo}-0`), SENAL_C, { limpar: true })).toBe(SENAL_C);
    await expect(page.getByTestId('tp-save')).toBeEnabled();

    const criada = page.waitForResponse(ehPostDaVersao);
    await page.getByTestId('tp-save').click();
    const resp = await criada;
    expect(resp.status(), await resp.text()).toBe(201);
    const body = (await resp.json()) as { data: { id: string; version: string; editedFromVersionId: string } };
    expect(body.data.version).toBe('V.1.1');
    expect(body.data.editedFromVersionId).toBe(versaoV10);
    await page.getByTestId('therapeutic-project-close').click();
    await expect(page.getByTestId('therapeutic-project-drawer')).toHaveCount(0);

    // a minor nova mostra a lista NOVA...
    await page.getByTestId(`tp-view-${body.data.id}`).click();
    const drawer = page.getByTestId('therapeutic-project-drawer');
    await expect(drawer).toHaveAttribute('data-mode', 'view');
    expect(await drawer.getByTestId(`tpv-om-item-${plano.objetivo.id}`).getByRole('listitem').allTextContents()).toEqual([SENAL_C, SENAL_B]);
    await page.getByTestId('therapeutic-project-close').click();
    await expect(page.getByTestId('therapeutic-project-drawer')).toHaveCount(0);
    // ...e a versão anterior continua com a ANTIGA
    await page.getByTestId(`tp-view-${versaoV10}`).click();
    expect(await page.getByTestId('therapeutic-project-drawer').getByTestId(`tpv-om-item-${plano.objetivo.id}`).getByRole('listitem').allTextContents()).toEqual([SENAL_A, SENAL_B]);
    expect(contagens(pacienteA.patientId)).toEqual({ versoes: 2, linhasDeLista: 4 });
  });
});
