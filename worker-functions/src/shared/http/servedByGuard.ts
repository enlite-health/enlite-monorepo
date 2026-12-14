/**
 * T285 (card #72) — trava do strangler: rota com `servedBy` ≠ `monolith` em `architecture/ownership.json` só vale se tiver
 * teste de CARACTERIZAÇÃO (`tests/e2e/caracterizacao-*.e2e.test.ts`) que a nomeia. Esse é o teste que o serviço novo tem de passar
 * (a rede roda contra o monólito no job `backend-e2e`; contra o alvo novo, com `API_URL` apontando para ele).
 *
 * Função pura: o CLI (`scripts/guard-servedby.ts`) lê os arquivos; aqui só a regra, testável sem disco.
 * shortcut: "cobertura" = a rota `METHOD /path` (com os mesmos `:param` do ownership) aparece no texto de um arquivo de
 * caracterização, onde os cabeçalhos a listam; não prova que o teste a exercita. Subir o rigor (marcador estruturado por teste) quando a 1ª rota for extraída.
 */
import { isExtracted, norm, type OwnershipRoute } from './routeOwnership';

const MENCAO = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s`'")\],;]*)/g;

const chave = (method: string, path: string): string => `${method.toUpperCase()} ${norm(path.replace(/[.:]+$/, ''))}`;

/** `METHOD /path` de todas as rotas citadas nos textos de caracterização. */
export function rotasCaracterizadas(testes: readonly string[]): Set<string> {
  return new Set(testes.flatMap((t) => [...t.matchAll(MENCAO)].map((m) => chave(m[1], m[2]))));
}

/** Rotas já extraídas do monólito (`servedBy` novo) que nenhum teste de caracterização cita. Vazio = trava verde. */
export function rotasExtraidasSemCaracterizacao(routes: readonly OwnershipRoute[], testes: readonly string[]): string[] {
  const cobertas = rotasCaracterizadas(testes);
  return routes
    .filter((r) => isExtracted(r) && !cobertas.has(chave(r.method, r.path)))
    .map((r) => `${r.method.toUpperCase()} ${r.path} (servedBy: ${r.servedBy})`);
}
