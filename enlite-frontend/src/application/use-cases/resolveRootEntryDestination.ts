export interface RootEntryDeps {
  /** `missingFields` do servidor (`GET /api/workers/me`); `null` = "não apurei". */
  getMissingFields: () => Promise<string[] | null>;
  /** Vaga do questionário aberto (`GET /api/workers/me/prescreening/open`) ou `null`. */
  getOpenJobPostingId: () => Promise<string | null>;
  /** O token de `missingFields` cai na aba de documentos? (a tradução token→aba é de `incompleteFieldDestinations`) */
  isDocumentToken: (token: string) => boolean;
}

export const DOCUMENTS_DESTINATION = '/worker/profile?tab=documents';
export const prescreeningDestination = (jobPostingId: string): string => `/vacantes/${encodeURIComponent(jobPostingId)}/prescreening`;

/**
 * Para onde a prestadora logada vai ao ENTRAR pela raiz (spec 120): SÓ documentos pendentes → documentos; senão questionário
 * aberto → chat da vaga; senão `null` (home normal). Não recalcula completude: lê o que o servidor apurou.
 * Fail-safe: completude desconhecida (`null`) ou qualquer falha de rede → `null`, a home abre como sempre.
 */
export async function resolveRootEntryDestination(deps: RootEntryDeps): Promise<string | null> {
  try {
    const missing = await deps.getMissingFields();
    if (!Array.isArray(missing)) return null;
    // 131 F07: só desvia quando SÓ faltam documentos; pendência mista cai na home, que lista tudo.
    if (missing.length > 0 && missing.every(deps.isDocumentToken)) return DOCUMENTS_DESTINATION;
    const jobPostingId = await deps.getOpenJobPostingId();
    return jobPostingId ? prescreeningDestination(jobPostingId) : null;
  } catch {
    return null;
  }
}
