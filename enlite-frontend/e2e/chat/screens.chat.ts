/**
 * Spec 134, F14-1-25: the journeys of the inbox screens (list, preview, receipts, filters, team panel, names), through
 * the edge with no data double. Run with the stack of `stack.sh` up. Each test seeds its own people and conversations.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { seed, type Seeded } from './seed';
import { bubble, bubbles, closeSessions, enter, login, row, say, type Language } from './session';

const HELLO = 'CANARIO-134 hola';
let data: Seeded;

async function providerSays(...texts: string[]): Promise<void> {
  const provider = await data.device(data.provider, data.cases[0].conversationId);
  for (const text of texts) await provider.send(text);
  provider.close();
}

test.beforeEach(async () => {
  data = await seed();
  await providerSays(HELLO);
});
test.afterEach(closeSessions);

const preview = (page: Page, i: 0 | 1) => row(page, data.cases[i]).getByTestId('chat-row-preview');
const badge = (page: Page, i: 0 | 1) => row(page, data.cases[i]).getByTestId('chat-row-unread');
const panel = (page: Page) => page.getByTestId('chat-info-panel');

async function openPanel(browser: Browser, language: Language = 'es'): Promise<Page> {
  const page = await enter(browser, data.a, data.cases[0], language);
  await page.getByTestId('chat-info-button').click();
  await expect(panel(page)).toBeVisible();
  return page;
}

test('list: the preview with its prefix shows without opening the conversation', async ({ browser }) => {
  const a = await enter(browser, data.a);
  await expect(preview(a, 0)).toHaveText(`Prestador: ${HELLO}`);
  await expect(a.getByTestId('chat-conversation-pane')).toHaveCount(0);
});

test('list: a message in a closed conversation updates its preview and counter', async ({ browser }) => {
  const a = await enter(browser, data.a);
  await expect(preview(a, 0)).toHaveText(`Prestador: ${HELLO}`);
  await expect(badge(a, 0)).toHaveText('1');
  await providerSays('CANARIO-134 segundo');
  await expect(preview(a, 0)).toHaveText('Prestador: CANARIO-134 segundo');
  await expect(badge(a, 0)).toHaveText('2');
});

test('list: a conversation with no message has no preview and no counter', async ({ browser }) => {
  const a = await enter(browser, data.a);
  await expect(preview(a, 0)).toHaveText(`Prestador: ${HELLO}`);
  await a.waitForTimeout(3000); // the peek of the other conversation, if any, would land here
  await expect(preview(a, 1).filter({ hasNotText: 'Sin actividad' })).toHaveCount(0);
  await expect(badge(a, 1)).toHaveCount(0);
});

test('receipts: a list that only previews the message does not tell the author it was received', async ({ browser }) => {
  const b = await enter(browser, data.b);
  const a = await enter(browser, data.a, data.cases[1]);
  const text = 'CANARIO-134 solo lista';
  await say(a, text);
  await expect(preview(b, 1)).toHaveText(`Coordinación: ${text}`); // b has the message, through the preview
  await a.waitForTimeout(3000); // a receipt sent by the preview would land here
  await expect(bubble(a, text)).toContainText('Enviado');
  await expect(bubble(a, text)).not.toContainText('Recibido');
  await expect(bubble(a, text)).not.toContainText('Leído');
  await row(b, data.cases[1]).click();
  await expect(bubble(a, text)).toContainText('Leído');
});

test('filters: unread lists only unread, and the one that is open stays after being read', async ({ browser }) => {
  const a = await enter(browser, data.a);
  await expect(a.getByTestId('chat-conversation')).toHaveCount(2);
  await a.getByTestId('chat-filter-unread').click();
  await expect(a).toHaveURL(/f=unread/);
  await expect(a.getByTestId('chat-conversation')).toHaveCount(1);
  await row(a, data.cases[0]).click();
  await expect(bubble(a, HELLO)).toHaveCount(1);
  await expect(badge(a, 0)).toHaveCount(0);
  await expect(row(a, data.cases[0])).toBeVisible();
});

test('filters: with everything read, the list and the panel say so', async ({ browser }) => {
  const a = await enter(browser, data.a, data.cases[0]);
  await expect(badge(a, 0)).toHaveCount(0);
  await a.goto('/admin/chat?f=unread');
  await expect(a.getByTestId('chat-empty-unread')).toContainText('No tenés mensajes sin leer');
  await expect(a.getByTestId('chat-empty-unread')).toContainText('Cuando alguien te escriba, lo vas a ver acá.');
  await expect(a.getByTestId('chat-empty-panel')).toContainText('Tu bandeja está al día.');
});

test('conversation: opening after the preview brings the history, 24 of 60, under "Hoy"', async ({ browser }) => {
  await providerSays(...Array.from({ length: 59 }, (_, i) => `CANARIO-134 historia ${i + 2}`));
  const a = await enter(browser, data.a);
  await expect(preview(a, 0)).toHaveText('Prestador: CANARIO-134 historia 60');
  await row(a, data.cases[0]).click();
  await expect(bubbles(a)).toHaveCount(24);
  await expect(bubbles(a).last()).toContainText('CANARIO-134 historia 60');
  await expect(bubbles(a).first()).toContainText('CANARIO-134 historia 37');
  await expect(a.getByTestId('chat-day')).toHaveText('Hoy');
});

test('conversation: what is sent is marked "Leído" when the other side opens it', async ({ browser }) => {
  const a = await enter(browser, data.a, data.cases[1]);
  await say(a, 'CANARIO-134 para leer');
  await expect(bubble(a, 'CANARIO-134 para leer')).toContainText('Enviado');
  await enter(browser, data.b, data.cases[1]);
  await expect(bubble(a, 'CANARIO-134 para leer')).toContainText('Leído');
});

test('conversation: after visiting another one, the preview updates and reopening shows the message (R8)', async ({ browser }) => {
  const a = await enter(browser, data.a, data.cases[0]);
  await expect(bubble(a, HELLO)).toHaveCount(1);
  await row(a, data.cases[1]).click();
  await expect(bubble(a, HELLO)).toHaveCount(0);
  await providerSays('CANARIO-134 mientras', 'CANARIO-134 tanto');
  await expect(preview(a, 0)).toHaveText('Prestador: CANARIO-134 tanto');
  await row(a, data.cases[0]).click();
  for (const text of [HELLO, 'CANARIO-134 mientras', 'CANARIO-134 tanto']) await expect(bubble(a, text)).toHaveCount(1);
});

test('team panel: the right count, "vos", it closes, and it offers no change', async ({ browser }) => {
  const a = await openPanel(browser);
  await expect(panel(a)).toContainText('Miembros · 5');
  await expect(panel(a).getByRole('listitem')).toHaveCount(5);
  await expect(panel(a).getByRole('listitem').filter({ hasText: 'vos' })).toContainText('Canario Coordinadora');
  await expect(panel(a).getByRole('button')).toHaveCount(1); // close: nothing to add or to archive
  await expect(panel(a).locator('input, select, [role="switch"]')).toHaveCount(0);
  await panel(a).getByRole('button', { name: 'Cerrar' }).click();
  await expect(panel(a)).toHaveCount(0);
});

test('no conversation open: the text and the unread badge, which leaves with the last unread', async ({ browser }) => {
  const a = await enter(browser, data.a);
  const empty = a.getByTestId('chat-empty-panel');
  await expect(empty).toContainText('Elegí una conversación');
  await expect(empty).toContainText('Acá llegan los mensajes de los equipos, desde la app EnLite.');
  await expect(empty).toContainText('1 sin leer');
  await row(a, data.cases[0]).click();
  await expect(badge(a, 0)).toHaveCount(0);
  await a.goto('/admin/chat');
  await expect(row(a, data.cases[0])).toBeVisible();
  await expect(empty).toContainText('Elegí una conversación');
  await expect(empty).not.toContainText('sin leer');
});

test('no conversation at all: "Sin conversaciones"', async ({ browser }) => {
  const nobody = await enter(browser, data.empty);
  await expect(nobody.getByTestId('chat-empty')).toContainText('Sin conversaciones');
  await expect(nobody.getByTestId('chat-empty-panel')).not.toContainText('sin leer');
});

test('names: with the cells, patient, members, shift, author and the patient file', async ({ browser }) => {
  const [first] = data.cases;
  const patient = `Paciente ${first.patientSurname}`;
  const a = await enter(browser, data.a);
  await expect(row(a, first)).toContainText(`Equipo · ${patient}`);
  await row(a, first).click();
  await expect(a.getByTestId('chat-header')).toContainText(`Equipo · ${patient}`);
  await expect(a.getByTestId('chat-header-subtitle')).toContainText('Canaria');
  await expect(a.getByTestId('chat-scroll').getByText(`Canaria ${data.providerSurname}`, { exact: true })).toBeVisible();
  await a.getByTestId('chat-info-button').click();
  const provider = panel(a).getByRole('listitem').filter({ hasText: `Canaria ${data.providerSurname}` });
  await expect(provider).toContainText('lun');
  await expect(provider).toContainText('mié');
  await expect(provider).toContainText('08 a 16');
  await expect(panel(a)).toContainText('Canario Apoyo');
  await panel(a).getByText('Ver ficha del paciente').click();
  await expect(a).toHaveURL(new RegExp(`/admin/patients/${first.patientId}`));
  await expect(a.getByText(new RegExp(first.patientSurname, 'i')).first()).toBeVisible();
});

test('names: with `patient_chat:join` only, case number and roles, and no surname in the real answers', async ({ browser }) => {
  const [first] = data.cases;
  const page = await login(browser, data.bare);
  const answers: { url: string; body: Promise<string> }[] = [];
  page.on('response', (response) => {
    if (response.url().includes('/api/admin/chat/') && response.request().method() === 'POST') {
      answers.push({ url: response.url(), body: response.text() });
    }
  });
  await page.getByText('Mensajería', { exact: true }).click();
  await expect(row(page, first)).toContainText(`Equipo · Caso EN${first.caseNumber}`);
  await row(page, first).click();
  await expect(bubble(page, HELLO)).toHaveCount(1);
  await page.getByTestId('chat-info-button').click();
  await expect(panel(page)).toContainText('Miembros · 5');
  await expect(panel(page).getByRole('listitem').filter({ hasText: 'Prestador' })).toHaveCount(2);
  await expect(panel(page)).toContainText('Canario Coordinadora'); // colleagues keep their names
  await expect(panel(page).getByText('Ver ficha del paciente')).toHaveCount(0);
  await expect(page.getByTestId('chat-page')).not.toContainText(first.patientSurname);
  await expect(page.getByTestId('chat-page')).not.toContainText(data.providerSurname);

  await expect.poll(() => answers.map((answer) => answer.url.split('/').pop()).sort().join()).toContain('case-labels,participants');
  for (const body of await Promise.all(answers.map((answer) => answer.body))) {
    expect(body).not.toContain(first.patientSurname);
    expect(body).not.toContain(data.providerSurname);
    expect(body).toContain('"success":true');
  }
});

test('names: a participant who never entered the chat is in the panel', async ({ browser }) => {
  const a = await openPanel(browser);
  await expect(panel(a).getByRole('listitem').filter({ hasText: `Segundo ${data.providerSurname}` })).toContainText('Prestador');
});

test('pt-BR: the labels of the list', async ({ browser }) => {
  const a = await enter(browser, data.a, undefined, 'pt-BR');
  await expect(a.getByTestId('chat-breadcrumb')).toContainText('Comunicação');
  await expect(a.getByTestId('chat-breadcrumb')).toContainText('Mensagens');
  await expect(a.getByTestId('chat-filter-all')).toHaveText('Todos');
  await expect(a.getByTestId('chat-filter-unread')).toHaveText('Não lidos');
  await expect(a.getByTestId('chat-filter-teams')).toHaveText('Equipes');
  await expect(row(a, data.cases[0])).toContainText(`Equipe · Paciente ${data.cases[0].patientSurname}`);
  await expect(preview(a, 0)).toHaveText(`Prestador: ${HELLO}`);
  await expect(a.getByTestId('chat-empty-panel')).toContainText('Escolha uma conversa');
  await expect(a.getByTestId('chat-empty-panel')).toContainText('1 não lida');
  await row(a, data.cases[0]).click();
  await expect(a.getByTestId('chat-day')).toHaveText('Hoje');
  await a.goto('/admin/chat?f=unread');
  await expect(a.getByTestId('chat-empty-unread')).toContainText('Você não tem mensagens não lidas');
});

test('pt-BR: the labels of the team panel', async ({ browser }) => {
  const a = await openPanel(browser, 'pt-BR');
  for (const label of ['Informações da equipe', 'Equipe por paciente', 'Membros · 5', 'você', 'Coordenação', 'Ver ficha do paciente']) {
    await expect(panel(a)).toContainText(label);
  }
  await expect(panel(a)).toContainText('seg');
  await expect(panel(a)).toContainText('08 às 16');
  await expect(panel(a).getByRole('button', { name: 'Fechar' })).toBeVisible();
});
