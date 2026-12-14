/**
 * Card #42a (T307a, DS-2.3) — normalização por rota do comparador do Parallel Run. VERSIONADA aqui: mudar uma regra
 * sobe `version` e o log passa a carregar o número novo (dá para separar as janelas de medição).
 *
 * Chave = `METHOD /path` com o MESMO template do `architecture/ownership.json` (ex.: `GET /api/foo/:id`).
 * Sintaxe dos caminhos: chaves separadas por `.`; arrays são atravessados implicitamente
 * (`items.updated_at` ignora `updated_at` em cada elemento de `items`). `unordered` aceita `$` para o array raiz.
 *
 * Regras duras (DS-2.3):
 *  - `ignore` só para campo VOLÁTIL GERADO (timestamp de geração, request id). Normalizar campo de dado de negócio é
 *    proibido: esconderia a divergência que o Parallel Run existe para achar. Todo campo ignorado exige `motivo`.
 *  - `unordered` só quando a rota NÃO tem ORDER BY (a ordem do monólito não é contrato).
 *  - Nada de serviço ou domínio hardcoded no comparador: cada serviço registra suas rotas AQUI, no PR do passo S3.
 */
export interface IgnoredField {
  /** Caminho do campo (ver sintaxe acima). */
  path: string;
  /** Por que é volátil/gerado. Obrigatório e não vazio (o teste e o middleware recusam sem). */
  motivo: string;
}

export interface RouteNormalization {
  version: number;
  ignore: readonly IgnoredField[];
  /** Caminhos de arrays cuja ordem não é contrato (`$` = corpo inteiro é o array). */
  unordered?: readonly string[];
}

export type NormalizationTable = Readonly<Record<string, RouteNormalization>>;

/** Vazia de propósito: a 1ª entrada nasce no PR do S3 do 1º serviço (patient), com o motivo medido na rota real. */
export const NORMALIZATION: NormalizationTable = {};

export const routeKey = (method: string, path: string): string => `${method.toUpperCase()} ${path}`;

/** Lança se algum campo ignorado não tem `motivo` (ou se `version` não é inteiro ≥ 1). */
export function validateNormalization(table: NormalizationTable): void {
  for (const [key, rule] of Object.entries(table)) {
    if (!Number.isInteger(rule.version) || rule.version < 1) throw new Error(`normalização de "${key}": version inválida`);
    for (const f of rule.ignore) {
      if (!f.path || !f.motivo?.trim()) throw new Error(`normalização de "${key}": campo ignorado sem motivo`);
    }
  }
}
