/**
 * Templates WhatsApp da régua (spec 123, SUP-13): catálogo → corpo do Content API (Twilio).
 *
 *   --dry-run (padrão)  valida e imprime 1 linha JSON por slug. SEM rede.
 *   --criar             cria o Content (reversível). Exige --confirmado e TEMPLATE_SUBMISSION_ENABLED=true.
 *   --submeter          cria e pede aprovação WhatsApp (IRREVERSÍVEL: nome queima na WABA). Mesmas exigências.
 * --criar/--submeter são a P-1 (ato humano): o agente nunca roda com --confirmado.
 *
 * Uso: npx ts-node -r dotenv/config -r tsconfig-paths/register scripts/regua-templates.ts [--dry-run]
 */
import { TwilioContentWriter } from '../src/modules/notification/infrastructure/TwilioContentWriter';
import { TEMPLATES, VAR_PLACEHOLDER, type WhatsAppTemplate } from '../src/modules/regua/infrastructure/templates/reguaTemplateCatalog';

type Env = Record<string, string | undefined>;
// Categoria Meta: a régua é operacional (convites, lembretes, confirmações) → UTILITY.
const CATEGORY = 'UTILITY';

/** `{nome}` do catálogo vira `{{n}}` (posição em `vars`), que é o que o Twilio numera. */
export function toContent(t: WhatsAppTemplate) {
  const body = t.body.replace(VAR_PLACEHOLDER, (_, v: string) => `{{${t.vars.indexOf(v) + 1}}}`);
  return { friendlyName: t.slug, language: t.language, body, variaveis: t.vars, botoes: t.buttons.map(({ id, title }) => ({ id, title })) };
}

export async function main(argv: string[], env: Env): Promise<{ rc: number; lines: string[] }> {
  const has = (f: string) => argv.includes(f);
  const wa = TEMPLATES.filter((t): t is WhatsAppTemplate => t.medium === 'WHATSAPP');
  const lines: string[] = [];

  if (!has('--criar') && !has('--submeter')) {
    for (const t of wa) {
      const c = toContent(t);
      lines.push(JSON.stringify({
        slug: t.slug, language: t.language, type: c.botoes.length ? 'twilio/quick-reply' : 'twilio/text',
        variables: c.variaveis.length, buttons: c.botoes.map((b) => b.id),
      }));
    }
    return { rc: 0, lines };
  }

  if (!has('--confirmado')) return { rc: 2, lines: ['--criar/--submeter exigem --confirmado (ato humano, P-1)'] };
  const writer = new TwilioContentWriter(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, env.TEMPLATE_SUBMISSION_ENABLED);
  if (writer.indisponivel) return { rc: 3, lines: [`indisponível: ${writer.indisponivel}`] };

  for (const t of wa) {
    const { sid } = await writer.criarContent(toContent(t));
    lines.push(JSON.stringify({ slug: t.slug, contentSid: sid, submetido: has('--submeter') }));
    if (has('--submeter')) await writer.submeterParaAprovacao(sid, t.slug, CATEGORY);
  }
  return { rc: 0, lines };
}

/* istanbul ignore next -- entrypoint do CLI: só roda fora de teste (require.main === module) */
if (require.main === module) {
  main(process.argv.slice(2), process.env).then(({ rc, lines }) => {
    lines.forEach((l) => process.stdout.write(`${l}\n`));
    process.exit(rc);
  });
}
