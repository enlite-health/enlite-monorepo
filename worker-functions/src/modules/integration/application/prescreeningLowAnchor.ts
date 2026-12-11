/**
 * Âncora do extremo baixo (spec 116, D-22): `low_anchor` = exemplo de resposta que NÃO cumpre. Os dois escritores da lista
 * (tela e sync da Talentum) regravam a lista por DELETE+INSERT; aqui mora a regra única de preservação, sem SQL.
 * Chave da ligação = (vaga, lower(btrim(question))), a mesma de F10 — nunca a posição.
 */
import { logger } from '@shared/logging';

export interface StoredAnchorRow { question: string; low_anchor: string | null }
/** `lowAnchor` undefined = campo AUSENTE no fio (preservar); `null` = limpar; texto = gravar. */
export interface IncomingAnchorQuestion { question: string; lowAnchor?: string | null }

/** Branco vira null (nunca 400/500 pelo CHECK); texto útil é gravado aparado. */
export function normalizeAnchor(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

const keyOf = (question: string): string => question.trim().toLowerCase();

function countByKey(questions: ReadonlyArray<{ question: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const q of questions) counts.set(keyOf(q.question), (counts.get(keyOf(q.question)) ?? 0) + 1);
  return counts;
}

/**
 * Valor explícito vence a chave. Campo ausente: herda a âncora gravada da MESMA pergunta (mesma chave); chave repetida
 * (na lista gravada ou na nova) é ambígua e fica NULL. `lost` = âncoras gravadas que não sobreviveram a um escritor que
 * não manda o campo (texto mudado ou chave ambígua); escritor que manda o campo em todas as perguntas não perde nada.
 */
export function resolveLowAnchors(
  stored: ReadonlyArray<StoredAnchorRow>,
  incoming: ReadonlyArray<IncomingAnchorQuestion>,
): { anchors: Array<string | null>; lost: number } {
  const storedCount = countByKey(stored);
  const incomingCount = countByKey(incoming);
  const storedAnchor = new Map(stored.map((s) => [keyOf(s.question), s.low_anchor] as const));
  const carried = new Set<string>();
  const explicit = new Set<string>();

  const anchors = incoming.map((q) => {
    const key = keyOf(q.question);
    if (q.lowAnchor !== undefined) {
      explicit.add(key);
      return normalizeAnchor(q.lowAnchor);
    }
    const unambiguous = storedCount.get(key) === 1 && incomingCount.get(key) === 1;
    if (!unambiguous) return null;
    carried.add(key);
    return storedAnchor.get(key) ?? null;
  });

  const preserving = incoming.some((q) => q.lowAnchor === undefined);
  const lost = preserving
    ? stored.filter((s) => s.low_anchor !== null && !carried.has(keyOf(s.question)) && !explicit.has(keyOf(s.question))).length
    : 0;
  return { anchors, lost };
}

/** Só o número, nunca o texto da âncora. */
export function logLowAnchorLoss(jobPostingId: string, lost: number): void {
  if (lost > 0) logger.info({ msg: 'prescreening_low_anchor_lost', jobPostingId, lost });
}
