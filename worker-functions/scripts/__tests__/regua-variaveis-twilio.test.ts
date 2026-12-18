import { toContent } from '../regua-templates';
import { TEMPLATES, VAR_PLACEHOLDER, type WhatsAppTemplate } from '../../src/modules/regua/infrastructure/templates/reguaTemplateCatalog';
import { twilioVariables } from '../../src/modules/regua/infrastructure/PgReguaMessageComposer';
import { TwilioMessagingService } from '../../src/modules/notification/infrastructure/TwilioMessagingService';
import type { MessageTemplateRepository } from '../../src/modules/notification/infrastructure/MessageTemplateRepository';

/**
 * Contrato ponta a ponta da régua no WhatsApp (bug de 18/12/2026: 112 envios com
 * "The Content Variables parameter is invalid"). O corpo cadastrado na Twilio/banco é
 * o do script (`{{n}}` = posição em `vars`); o envio mapeia as chaves pelo corpo.
 * O texto que a Twilio monta tem de ser o texto do catálogo, sem buraco nem troca.
 */
const twilio = new TwilioMessagingService({} as MessageTemplateRepository);
const render = (body: string, vars: Record<string, string>): string => body.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? `{{${k}}}`);

describe('régua → Twilio: variáveis chegam na posição certa de cada template', () => {
  const whatsapp = TEMPLATES.filter((t): t is WhatsAppTemplate => t.medium === 'WHATSAPP');

  it('cobre os templates de WhatsApp do catálogo', () => {
    expect(whatsapp.length).toBeGreaterThan(50); // 0 template não é verde
  });

  it.each(whatsapp.map((t) => [t.slug, t] as const))('%s', (_slug, t) => {
    const values = Object.fromEntries(t.vars.map((v) => [v, `<${v}>`]));
    const sent = twilio.mapToContentVariables(toContent(t).body, twilioVariables(t, values));
    expect(Object.values(sent).filter((v) => v === '')).toEqual([]);
    expect(render(toContent(t).body, sent)).toBe(t.body.replace(VAR_PLACEHOLDER, (_, v: string) => `<${v}>`));
  });
});
