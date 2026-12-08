/**
 * Redator determinístico de texto clínico (PHI PR-A, DF-15) — roda ANTES de qualquer texto livre
 * seguir para o Vertex.
 *
 * shortcut: só remove LINHAS rotuladas ("Patologías:", "Diagnóstico:", "CID-11:", "Dx:" ...). Clínico no
 * meio de prosa livre ou sem rótulo passa; o catálogo CID-11 (banco) ainda não é consultado. Fechar isso
 * é o P-2 (PDF/texto livre com garantia contratual), não este redator.
 */
const CLINICAL_LABEL =
  /^\s*[-*•]?\s*(patolog[^\s:–-]*|pathology[^\s:–-]*|diagn[^\s:–-]*|cid(?:[- ]?1[01])?|icd(?:[- ]?1[01])?|dx)\s*[:\-–]/i;

export function redactClinicalLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !CLINICAL_LABEL.test(line))
    .join('\n');
}
