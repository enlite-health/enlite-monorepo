/**
 * talentum-paridade-120-pages.ts — Page Objects do e2e de paridade da spec 120 (T706): a tela do operador que monta e publica o
 * questionario, o chat da prestadora e o Kanban da vaga. So locators e gestos de tela; as asserções ficam no spec.
 * Gesto humano: click + keyboard.type (nunca fill), como a régua do projeto manda.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { acceptNotice } from './chat-117-stack';
import { openKanban, waitForCardInStage } from '../helpers/talentumWebhookHelper';

export interface PerguntaDoOperador {
  text: string;
  expected: string;
  weight: number;
  /** Configuração avançada: `Requerida` (um `no` nela reprova na hora). */
  required?: boolean;
}

/** `/admin/vacancies/:id/talentum`: perguntas, respostas esperadas, pesos e o botão Publicar (es-AR). */
export class OperadorTalentumConfigPage {
  constructor(private readonly page: Page, private readonly vacancyId: string) {}

  private readonly addQuestion = () => this.page.getByRole('button', { name: 'Agregar Pregunta' });
  private readonly questionBox = (i: number): Locator => this.page.getByPlaceholder('¿Cuál es tu experiencia con pacientes TEA?').nth(i);
  private readonly expectedBox = (i: number): Locator => this.page.getByPlaceholder('Experiencia mínima de 6 meses').nth(i);
  private readonly weightBox = (i: number): Locator => this.page.locator('input[type="number"]').nth(i);
  readonly publish = (): Locator => this.page.getByRole('button', { name: 'Publicar', exact: true });

  private async type(box: Locator, text: string): Promise<void> {
    await box.click();
    await this.page.keyboard.type(text);
    await expect(box).toHaveValue(text);
  }

  /**
   * Ao abrir sem descricao salva, a tela gera conteudo com IA (no e2e, o stub de Vertex do monolito) e preenche perguntas sugeridas.
   * O operador descarta as sugestoes e monta as dele: espera a geracao acabar, apaga cada pergunta (a lixeira de pergunta vem antes
   * da de FAQ no DOM).
   */
  async open(): Promise<void> {
    await this.page.goto(`/admin/vacancies/${this.vacancyId}/talentum`);
    await this.descartarSugestoes();
  }

  /** Ja NA tela (chegou do passo 1 do cadastro, sem recarregar): espera a IA acabar e apaga as perguntas sugeridas. */
  async descartarSugestoes(): Promise<void> {
    await expect(this.addQuestion()).toBeVisible({ timeout: 60_000 });
    await expect(this.page.getByText('Generando contenido con IA...')).toHaveCount(0, { timeout: 60_000 });
    const lixeira = this.page.locator('button:has(svg.lucide-trash-2)');
    for (let n = await this.page.getByPlaceholder('¿Cuál es tu experiencia con pacientes TEA?').count(); n > 0; n--) {
      await lixeira.first().click();
    }
    await expect(this.page.getByText('Aún no hay preguntas configuradas')).toBeVisible();
  }

  async fill(questions: PerguntaDoOperador[]): Promise<void> {
    let expandidas = 0; // so as expandidas exibem os checkboxes; em ordem de DOM, a nova e a de indice `expandidas`
    for (const [i, q] of questions.entries()) {
      await this.addQuestion().click();
      await this.type(this.questionBox(i), q.text);
      await this.type(this.expectedBox(i), q.expected);
      const w = this.weightBox(i);
      await w.click();
      await this.page.keyboard.press('ControlOrMeta+A');
      await this.page.keyboard.type(String(q.weight));
      await expect(w).toHaveValue(String(q.weight));
      if (q.required) {
        await this.page.getByRole('button', { name: 'Configuración avanzada' }).nth(i).click();
        const requerida = this.page.getByLabel('Requerida').nth(expandidas);
        await requerida.check();
        await expect(requerida).toBeChecked();
        expandidas += 1;
      }
    }
  }

  /** Publicar: o front salva a configuração, publica e vai para o detalhe da vaga (o monólito carrega o questionário no serviço). */
  async publicar(): Promise<void> {
    await this.publish().click();
    await expect(this.page).toHaveURL(new RegExp(`/admin/vacancies/${this.vacancyId}$`), { timeout: 60_000 });
  }
}

/**
 * Caminho do operador que CRIA a vaga (D425: a vaga nasce do servico contratado): ficha do paciente -> aba Servicio Contratado ->
 * foguete (cria o rascunho) -> Rascunho -> Completar (passo 1 "Datos de la vacante") -> Guardar, que chama a IA e abre o passo 2.
 */
export class CriaVagaPeloPasso1Page {
  constructor(private readonly page: Page, private readonly patientId: string) {}

  /** Clica o foguete do servico e devolve o id da vaga que a API criou (lido da resposta; nada e enviado no lugar da tela). */
  async clicarFoguete(serviceId: string): Promise<string> {
    await this.page.goto(`/admin/patients/${this.patientId}`);
    const tabs = this.page.getByTestId('patient-profile-tabs');
    await expect(tabs).toBeVisible({ timeout: 30_000 });
    await tabs.getByRole('button', { name: 'Servicio Contratado' }).click();
    const foguete = this.page.getByTestId(`contracted-service-activate-recruitment-${serviceId}`);
    await expect(foguete).toBeVisible({ timeout: 30_000 });
    const criada = this.page.waitForResponse((r) => r.request().method() === 'POST' && /\/activate-recruitment$/.test(r.url()), { timeout: 30_000 });
    await foguete.click();
    const res = await criada;
    expect(res.status()).toBe(201);
    const id = ((await res.json()) as { data?: { vacancyId?: string } }).data?.vacancyId;
    expect(id, 'activate-recruitment devolveu a vaga').toBeTruthy();
    return id!;
  }

  /** Rascunho -> Completar -> passo 1: digita o salario e Guarda; termina no passo 2 (`/talentum`), depois da IA. */
  async completarPasso1(vacancyId: string, salario: string): Promise<void> {
    await this.page.goto(`/admin/vacancies/${vacancyId}/borrador`);
    const completar = this.page.getByTestId('complete-vacancy-btn');
    await expect(completar).toBeVisible({ timeout: 30_000 });
    await completar.click();
    await expect(this.page).toHaveURL(new RegExp(`/admin/vacancies/${vacancyId}/edit$`), { timeout: 30_000 });
    await expect(this.page.getByTestId('profession-checkbox-AT')).toBeChecked(); // vem pre-marcada do servico
    const campo = this.page.getByTestId('salary-text-input');
    await campo.click();
    await this.page.keyboard.press('ControlOrMeta+A');
    await this.page.keyboard.press('Backspace');
    await this.page.keyboard.type(salario);
    await expect(campo).toHaveValue(salario);
    const guardar = this.page.getByTestId('create-vacancy-save-btn');
    await expect(guardar).toBeEnabled({ timeout: 15_000 });
    await guardar.click();
    await expect(this.page).toHaveURL(new RegExp(`/admin/vacancies/${vacancyId}/talentum`), { timeout: 90_000 });
  }
}

/** `/vacantes/:id/prescreening`: aviso, entrada e chat da prestadora. */
export class ChatPrestadoraPage {
  constructor(private readonly page: Page) {}

  readonly progress = (): Locator => this.page.getByTestId('chat-progress');
  private readonly composer = (): Locator => this.page.getByTestId('chat-composer').getByRole('textbox');

  async abrir(jobId: string): Promise<void> {
    await this.page.goto(`/vacantes/${jobId}/prescreening`);
    await acceptNotice(this.page);
    await this.page.getByTestId('chat-entry-start').click();
    await expect(this.progress()).toBeVisible({ timeout: 30_000 });
  }

  async responder(text: string): Promise<void> {
    await this.composer().click();
    await this.page.keyboard.type(text);
    await expect(this.composer()).toHaveValue(text);
    await this.page.getByTestId('chat-send').click();
  }

  readonly fecho = (): Locator => this.page.getByTestId('chat-bubble').filter({ hasText: '¡Recibimos tus respuestas!' });
}

/** Detalhe da vaga em modo Kanban (card = `kanban-card-<wja.id>`, coluna = `kanban-column-<id>`). */
export class KanbanVagaPage {
  constructor(private readonly page: Page, private readonly vacancyId: string) {}

  abrir = (): Promise<void> => openKanban(this.page, this.vacancyId);

  /** Recarrega até o card aparecer com a etapa (`data-stage`) esperada. */
  esperarCard = (wjaId: string, etapa: string): Promise<void> =>
    waitForCardInStage(this.page, this.vacancyId, `kanban-card-${wjaId}`, etapa);

  card = (wjaId: string): Locator => this.page.locator(`[data-testid="kanban-card-${wjaId}"][data-stage]`).first();
  coluna = (id: string): Locator => this.page.getByTestId(`kanban-column-${id}`);
  selo = (wjaId: string): Locator => this.card(wjaId).getByTestId('talentum-badge');
  /** Second prescreening badge (internalStage); must not repeat the `selo` on a talentum card. */
  seloCompletado = (wjaId: string): Locator => this.card(wjaId).getByTestId('completado-badge');
  /** Motivo da recusa no card (Rechazados). */
  motivo = (wjaId: string): Locator => this.card(wjaId).getByTestId('rejection-badge');
  /** A nota e o numero ao lado da estrela do card. */
  nota = (wjaId: string): Locator => this.card(wjaId).locator('svg.lucide-star + span');
}
