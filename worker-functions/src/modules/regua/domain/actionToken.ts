// Corpo do token do link do e-mail (spec 123 DF-21). Puro: a assinatura HMAC vive na infraestrutura.
// Nenhum telefone, e-mail ou nome: só o passo, a ação, um nonce e a validade.

/** {link_declinar}, {link_motivo}, {link_agendamento}, {link_baixa} (DF-13). */
export const LINK_ACTIONS = ['declinar', 'motivo', 'agendar', 'baixa'] as const;
export type LinkAction = (typeof LINK_ACTIONS)[number];

export const ACTION_TOKEN_TTL_SECONDS = 7 * 86_400;

export type ActionTokenPayload = {
  stepId: string;
  action: LinkAction;
  nonce: string;
  /** Epoch em segundos. */
  exp: number;
};

export function encodeActionBody(p: ActionTokenPayload): string {
  return Buffer.from(JSON.stringify({ s: p.stepId, a: p.action, n: p.nonce, e: p.exp })).toString('base64url');
}

export function decodeActionBody(body: string): ActionTokenPayload | null {
  let raw: { s?: unknown; a?: unknown; n?: unknown; e?: unknown };
  try {
    raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof raw?.s !== 'string' || typeof raw.n !== 'string' || typeof raw.e !== 'number') return null;
  if (!LINK_ACTIONS.includes(raw.a as LinkAction)) return null;
  return { stepId: raw.s, action: raw.a as LinkAction, nonce: raw.n, exp: raw.e };
}

export function isActionTokenExpired(p: ActionTokenPayload, now: Date): boolean {
  return now.getTime() / 1000 > p.exp;
}
