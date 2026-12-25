// Portas do link do e-mail da régua (spec 123 DF-21). Só tipos do domínio: nenhum import de infraestrutura.
import type { ActionTokenPayload, LinkAction } from '../domain/actionToken';
import type { DeclineReason } from '../domain/regua01Invite';

export type ActionTokenCheck =
  | { ok: true; payload: ActionTokenPayload }
  | { ok: false; reason: 'MALFORMED' | 'BAD_SIGNATURE' | 'EXPIRED' };

/** Token assinado do link do e-mail (DF-21). */
export interface ActionTokens {
  issue(stepId: string, action: LinkAction, now: Date): string;
  verify(token: string, now: Date): ActionTokenCheck;
}

/**
 * DONE = efeito gravado agora; ALREADY = já estava registrado (idempotente); GONE = passo/instância não existe; UNAVAILABLE = efeito ainda
 * não ligado; FAILED = o efeito quebrou (nada gravado; a saída da régua para a falha, quando há, já foi aplicada).
 */
export type LinkActionOutcome = 'DONE' | 'ALREADY' | 'GONE' | 'UNAVAILABLE' | 'FAILED';

/** Efeito do POST do link do e-mail (DF-21). O GET nunca chama isto. */
export interface ReguaLinkActions {
  run(stepId: string, action: LinkAction, input: { reason?: DeclineReason; slot?: 1 | 2 | 3 }): Promise<LinkActionOutcome>;
}
