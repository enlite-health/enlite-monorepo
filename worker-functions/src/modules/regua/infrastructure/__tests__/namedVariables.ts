import type { ReguaMessage } from '../../application/ports';
import { TEMPLATES, type WhatsAppTemplate } from '../templates/reguaTemplateCatalog';

/** Lê pelo nome (`nome`, `link_vaga`…) as variáveis posicionais ("1".."n") que a régua manda à Twilio. */
function byName(slug: string, variables: Record<string, string>): Record<string, string> {
  const tpl = TEMPLATES.find((t): t is WhatsAppTemplate => t.medium === 'WHATSAPP' && t.slug === slug);
  if (!tpl) throw new Error(`template fora do catálogo: ${slug}`);
  return Object.fromEntries(tpl.vars.map((v, i) => [v, variables[String(i + 1)]]));
}

export function namedVariables<M extends ReguaMessage | null>(msg: M): M {
  if (!msg || msg.medium !== 'WHATSAPP') return msg;
  const wa = msg as Extract<ReguaMessage, { medium: 'WHATSAPP' }>;
  return { ...wa, variables: byName(wa.templateSlug, wa.variables) } as M;
}

/** Mesma leitura para a linha do `messaging_outbox` (e2e). */
export function withNamedVariables<R extends { template_slug: string; variables: Record<string, string> }>(row: R): R {
  return { ...row, variables: byName(row.template_slug, row.variables) };
}
