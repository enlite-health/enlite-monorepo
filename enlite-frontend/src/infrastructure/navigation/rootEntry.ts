/**
 * "Entrada pela raiz" (spec 120): o lembrete do WhatsApp manda `https://app.enlite.health`. Só a CARGA DO DOCUMENTO em `/`
 * (link, endereço digitado, recarregar) é entrada; voltar a `/` pelo logo/menu é navegação interna e abre a home normal.
 *
 * Por que não `location.key === 'default'`: a visitante deslogada cai em `/login` e depois do login volta a `/` com chave nova.
 * Com a marca no módulo (lida UMA vez, quando o bundle carrega, com a URL de entrada) a entrada sobrevive ao login e
 * `link → login → destino` funciona. A marca é consumida quando a decisão termina, então a navegação interna seguinte não a vê.
 * `https://app.enlite.health` e `https://app.enlite.health/` carregam o mesmo pathname `/`.
 */
let pending = typeof window !== 'undefined' && window.location.pathname === '/';

export const isRootEntryPending = (): boolean => pending;

export function consumeRootEntry(): void {
  pending = false;
}

/** Só para teste: arma/desarma a marca sem recarregar o módulo. */
export function setRootEntryForTest(value: boolean): void {
  pending = value;
}
