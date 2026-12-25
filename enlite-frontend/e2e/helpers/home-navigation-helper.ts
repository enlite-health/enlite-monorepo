/**
 * home-navigation-helper.ts — chegar à HOME do prestador por navegação INTERNA (spec 120).
 *
 * A CARGA do documento em `/` é a "entrada" do lembrete do WhatsApp: prestadora com documento pendente cai em
 * /worker/profile?tab=documents, sem pendência e com questionário aberto cai em /vacantes/<id>/prescreening. Os testes que olham
 * a HOME de quem tem pendência não podem carregar `/`; eles carregam outra rota do app e o router volta a `/` (a mesma coisa
 * que o clique no logo faz). O que o teste verifica na home não muda.
 */
import type { Page } from '@playwright/test';

/** Já com o app carregado numa rota que NÃO é `/`: o router passa a `/` sem recarregar o documento. */
export async function navigateToHomeInternally(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.waitForLoadState('networkidle');
}

/** Carrega /worker/profile (não é entrada) e volta a `/` pelo router. Equivale ao antigo `page.goto('/', { waitUntil: 'networkidle' })`. */
export async function gotoHomeInternally(page: Page): Promise<void> {
  await page.goto('/worker/profile', { waitUntil: 'networkidle', timeout: 30_000 });
  await navigateToHomeInternally(page);
}
