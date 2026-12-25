import type { Request, RequestHandler, Response } from 'express';
import { reportError } from '@shared/logging';
import type { LinkAction } from '../domain/actionToken';
import type { DeclineReason } from '../domain/regua01Invite';
import type { ActionTokens, ReguaLinkActions } from '../application/actionPorts';
import type { Clock, ReguaRepository } from '../application/ports';

// Rota pública do link do e-mail (spec 123 DF-21, SUP-17). GET só mostra a confirmação (0 efeito: scanner de
// e-mail abre o link); o POST executa e é idempotente. Sem cookie, sem script, sem recurso de terceiro.
// A URL vai ao log do Cloud Run: o token não tem telefone/e-mail/nome.

type Lang = 'es' | 'pt';
type Deps = { tokens: ActionTokens | null; steps: Pick<ReguaRepository, 'getStep'>; actions: ReguaLinkActions; clock: Clock };

const REASONS: DeclineReason[] = ['HORARIO', 'DISTANCIA', 'PERFIL_PACIENTE', 'OUTRO'];
const T = {
  es: {
    confirm: 'Confirmar', done: 'Listo, quedó registrado.', already: 'Ya estaba registrado.',
    declinar: '¿Confirmás que ya no te interesa esta vacante?', baixa: '¿Confirmás que no querés recibir más mensajes de Enlite?',
    motivo: '¿Por qué no te interesó?', agendar: 'Elegí tu horario:',
    reasons: { HORARIO: 'El horario', DISTANCIA: 'La distancia', PERFIL_PACIENTE: 'El perfil del paciente', OUTRO: 'Otro motivo' },
    bad: 'El enlace no es válido.', expired: 'El enlace venció.', gone: 'No encontramos este enlace.',
    off: 'Este servicio no está disponible por ahora.', soon: 'Esta opción todavía no está disponible.', invalid: 'Falta elegir una opción válida.',
    failed: 'No pudimos completar tu pedido en este momento.',
  },
  pt: {
    confirm: 'Confirmar', done: 'Pronto, ficou registrado.', already: 'Já estava registrado.',
    declinar: 'Você confirma que não tem mais interesse nesta vaga?', baixa: 'Você confirma que não quer mais receber mensagens da Enlite?',
    motivo: 'Por que não teve interesse?', agendar: 'Escolha seu horário:',
    reasons: { HORARIO: 'O horário', DISTANCIA: 'A distância', PERFIL_PACIENTE: 'O perfil do paciente', OUTRO: 'Outro motivo' },
    bad: 'O link não é válido.', expired: 'O link expirou.', gone: 'Não encontramos este link.',
    off: 'Este serviço está indisponível no momento.', soon: 'Esta opção ainda não está disponível.', invalid: 'Falta escolher uma opção válida.',
    failed: 'Não conseguimos concluir seu pedido agora.',
  },
} as const;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const lang = (req: Request): Lang => (String(req.headers['accept-language'] ?? '').toLowerCase().startsWith('pt') ? 'pt' : 'es');

function page(res: Response, status: number, l: Lang, body: string): void {
  res.status(status)
    .set({
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
    })
    .send(`<!doctype html><html lang="${l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Enlite</title></head>`
      + `<body style="font-family:Arial,sans-serif;max-width:480px;margin:40px auto;padding:0 16px;color:#333">${body}</body></html>`);
}

const msg = (res: Response, status: number, l: Lang, text: string) => page(res, status, l, `<p>${esc(text)}</p>`);

// Horário de Buenos Aires (a operação é na Argentina); só rótulo — a escolha vai pelo número 1..3 (SUP-24).
const slotLabel = (d: Date) => d.toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short' });

function form(action: LinkAction, token: string, l: Lang, slots: Date[] | null): string {
  const t = T[l];
  let fields = '';
  if (action === 'motivo') {
    fields = REASONS.map((r) => `<p><label><input type="radio" name="reason" value="${r}" required> ${esc(t.reasons[r])}</label></p>`).join('');
  } else if (action === 'agendar') {
    fields = (slots ?? []).map((d, i) => `<p><label><input type="radio" name="slot" value="${i + 1}" required> ${esc(slotLabel(d))}</label></p>`).join('');
  }
  return `<form method="post" action="/regua/acao"><p>${esc(t[action === 'declinar' ? 'declinar' : action === 'baixa' ? 'baixa' : action])}</p>${fields}`
    + `<input type="hidden" name="t" value="${esc(token)}"><button type="submit" style="padding:10px 20px">${esc(t.confirm)}</button></form>`;
}

export function createReguaActionHandlers(deps: Deps): { show: RequestHandler; execute: RequestHandler } {
  async function handle(req: Request, res: Response, mode: 'show' | 'execute'): Promise<void> {
    const l = lang(req);
    const t = T[l];
    if (!deps.tokens) return msg(res, 503, l, t.off); // SUP-17: sem segredo, falha fechada
    const raw = mode === 'execute' ? (req.body?.t ?? req.query.t) : req.query.t;
    const token = typeof raw === 'string' ? raw : '';
    const check = deps.tokens.verify(token, deps.clock.now());
    if (!check.ok) return msg(res, check.reason === 'EXPIRED' ? 410 : 400, l, check.reason === 'EXPIRED' ? t.expired : t.bad);
    const { stepId, action } = check.payload;
    const step = await deps.steps.getStep(stepId);
    if (!step) return msg(res, 404, l, t.gone);

    if (mode === 'show') return page(res, 200, l, form(action, token, l, step.offeredSlots));

    const reason = String(req.body?.reason ?? '') as DeclineReason;
    const slot = Number(req.body?.slot);
    if (action === 'motivo' && !REASONS.includes(reason)) return msg(res, 400, l, t.invalid);
    if (action === 'agendar' && !([1, 2, 3] as number[]).includes(slot)) return msg(res, 400, l, t.invalid);
    if (action === 'agendar' && !step.offeredSlots?.[slot - 1]) return msg(res, 400, l, t.invalid);

    const out = await deps.actions.run(stepId, action, { reason: action === 'motivo' ? reason : undefined, slot: action === 'agendar' ? (slot as 1 | 2 | 3) : undefined });
    if (out === 'GONE') return msg(res, 404, l, t.gone);
    if (out === 'UNAVAILABLE') return msg(res, 501, l, t.soon);
    if (out === 'FAILED') return msg(res, 200, l, t.failed);
    return msg(res, 200, l, out === 'ALREADY' ? t.already : t.done);
  }
  // O prestador nunca vê 500: erro vira a página neutra. Log só o nome da classe (a mensagem pode ecoar e-mail/telefone).
  const wrap = (mode: 'show' | 'execute'): RequestHandler => (req, res) => {
    handle(req, res, mode).catch((err: unknown) => {
      const failure = new Error((err as object | null)?.constructor?.name ?? 'unknown');
      failure.name = 'ReguaActionFailed';
      reportError(failure, { source: 'reguaActionRoutes', mode });
      if (!res.headersSent) msg(res, 200, lang(req), T[lang(req)].failed);
    });
  };
  return { show: wrap('show'), execute: wrap('execute') };
}
