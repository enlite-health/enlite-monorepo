/**
 * Templates WhatsApp da régua (spec 123, SUP-13): catálogo → corpo do Content API (Twilio).
 *
 *   --dry-run (padrão)  valida e imprime 1 linha JSON por slug. SEM rede.
 *   --criar             cria o Content (reversível). Exige --confirmado e TEMPLATE_SUBMISSION_ENABLED=true.
 *   --submeter          cria e pede aprovação WhatsApp (IRREVERSÍVEL: nome queima na WABA). Mesmas exigências.
 *   --slugs=a,b         só estes. Use ao incluir textos novos: sem ele, os já aprovados vão à Meta de novo.
 * --criar/--submeter são a P-1 (ato humano): o agente nunca roda com --confirmado.
 *
 * Ordem de segurança (cada degrau só vale se o anterior passou):
 *   0. validação offline dos 62 (qualquer violação = nada é enviado, nem a chamada de listar);
 *   1. FASE 1: lista a conta (reusa `regua_*` que já existe) e cria os que faltam; falhou 1 = para e NÃO submete;
 *   2. FASE 2 (--submeter): só com os 62 Contents em mãos, submete um a um.
 *
 * Uso: npx ts-node -r dotenv/config -r tsconfig-paths/register scripts/regua-templates.ts [--dry-run]
 */
import { TwilioContentWriter, type ConteudoParaCriar } from '../src/modules/notification/infrastructure/TwilioContentWriter';
import { idiomaTwilio } from '../src/modules/notification/domain/templateDraftRules';
import { amostraDaVariavel } from '../src/modules/notification/domain/templateSamples';
import { TEMPLATES, VAR_PLACEHOLDER, type WhatsAppTemplate } from '../src/modules/regua/infrastructure/templates/reguaTemplateCatalog';

type Env = Record<string, string | undefined>;
// Categoria Meta: a régua é operacional (convites, lembretes, confirmações) → UTILITY.
const CATEGORY = 'UTILITY';

/**
 * `{nome}` do catálogo vira `{{n}}` (posição em `vars`), que é o que o Twilio numera.
 * O idioma é convertido AQUI, na borda (`pt-BR` → `pt_BR`): a Twilio recusa hífen com
 * 92004 "Invalid language code". Derivado por `idiomaTwilio`, o mesmo do fluxo de rascunhos.
 */
export function toContent(t: WhatsAppTemplate) {
  const body = t.body.replace(VAR_PLACEHOLDER, (_, v: string) => `{{${t.vars.indexOf(v) + 1}}}`);
  return { friendlyName: t.slug, language: idiomaTwilio(t.language), body, variaveis: t.vars, botoes: t.buttons.map(({ id, title }) => ({ id, title })) };
}

/**
 * Limites, todos conferidos nas docs em 17/12/2026:
 * - corpo ≤ 1024: quick-reply https://www.twilio.com/docs/content/twilio-quick-reply (1.024) e corpo de template da Meta
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components (1.024). O `twilio/text` aceita 1.600
 *   (https://www.twilio.com/docs/content/twilio-text), mas todos os 62 vão à aprovação WhatsApp, então vale o teto da Meta.
 * - botões ≤ 10 e título ≤ 20, id ≤ 200: https://www.twilio.com/docs/content/twilio-quick-reply (a página geral
 *   https://www.twilio.com/docs/content/content-types-overview diz 25 para WhatsApp; usamos o mais estrito).
 * - friendly_name só [a-z0-9_]: https://www.twilio.com/docs/content/content-api-resources ("only lowercase alphanumeric characters and
 *   underscores", campo `name` do ApprovalRequests/whatsapp). ≤ 512 é o teto de nome da Meta — NÃO achei o número nas docs consultadas.
 * - language `xx` ou `xx_YY`: formato medido na conta (es_AR, pt_BR) e o da Meta
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview ; a doc da Twilio fala só em ISO 639-1.
 * - variáveis: https://www.twilio.com/docs/content/using-variables-with-content-api e, para a recusa da Meta (início/fim, não sequencial,
 *   variável demais para o texto), https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review — valor de exemplo obrigatório; corpo não pode
 *   começar/terminar em variável (nem seguida de pontuação) nem ter duas coladas; ≥ 2x+1 palavras fora de variável para x variáveis;
 *   ≤ 100. Posicional ordenado a partir de 1 + exemplo por parâmetro: Meta (templates/overview, "Parâmetros posicionais").
 */
const LIMITE = { corpo: 1024, botoes: 10, tituloBotao: 20, idBotao: 200, friendlyName: 512, variaveis: 100 } as const;

/** Violações (códigos curtos) de um Content, ANTES de qualquer chamada de rede. Vazio = ok. */
export function validarContent(c: ConteudoParaCriar): string[] {
  const v: string[] = [];
  if (!/^[a-z0-9_]+$/.test(c.friendlyName)) v.push('friendly_name_formato');
  if (c.friendlyName.length > LIMITE.friendlyName) v.push('friendly_name_longo');
  if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(c.language)) v.push('idioma_formato');
  if (c.body.length > LIMITE.corpo) v.push('corpo_longo');

  const botoes = c.botoes ?? [];
  if (botoes.length > LIMITE.botoes) v.push('botoes_demais');
  if (botoes.some((b) => b.title.length > LIMITE.tituloBotao)) v.push('botao_titulo_longo');
  if (botoes.some((b) => b.id.length > LIMITE.idBotao)) v.push('botao_id_longo');

  const usadas = [...c.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  const distintas = new Set(usadas);
  if (distintas.size > LIMITE.variaveis) v.push('variaveis_demais');
  if ([...distintas].some((n) => !c.variaveis[n - 1]?.trim())) v.push('variavel_sem_amostra');
  // SUP-40: a amostra enviada vem do mapa por nome; nome fora do mapa não vai à Meta com o próprio nome como exemplo.
  if (c.variaveis.some((nome) => !amostraDaVariavel(nome, c.language)?.trim())) v.push('variavel_sem_amostra_conhecida');
  if (Array.from({ length: Math.max(0, ...usadas) }, (_, i) => i + 1).some((n) => !distintas.has(n))) v.push('variavel_nao_sequencial');
  if (usadas.length > 0) {
    const t = c.body.trim();
    if (/^\{\{\d+\}\}/.test(t)) v.push('variavel_no_inicio');
    if (/\{\{\d+\}\}[\s.,;:!?¡¿)"'\]]*$/.test(t)) v.push('variavel_no_fim');
    if (/\}\}\s*\{\{/.test(c.body)) v.push('variaveis_adjacentes');
    const palavras = c.body.replace(/\{\{\d+\}\}/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length; // pontuação solta não é palavra
    if (palavras < 2 * usadas.length + 1) v.push('poucas_palavras_por_variavel');
  }
  return v;
}

const linha = (o: object) => JSON.stringify(o);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function main(argv: string[], env: Env, templates?: WhatsAppTemplate[]): Promise<{ rc: number; lines: string[] }> {
  const has = (f: string) => argv.includes(f);
  // A misspelled filter would silently mean "all", and submitting is irreversible.
  const strange = argv.filter((a) => !['--dry-run', '--criar', '--submeter', '--confirmado'].includes(a) && !a.startsWith('--slugs='));
  if (strange.length) return { rc: 2, lines: [`argumento desconhecido: ${strange.join(' ')}`] };
  const all = templates ?? TEMPLATES.filter((t): t is WhatsAppTemplate => t.medium === 'WHATSAPP');
  const only = argv.find((a) => a.startsWith('--slugs='))?.slice('--slugs='.length).split(',');
  const unknown = only?.filter((s) => !all.some((t) => t.slug === s)) ?? [];
  if (unknown.length) return { rc: 2, lines: [`slug fora do catálogo: ${unknown.join(', ')}`] };
  const wa = only ? all.filter((t) => only.includes(t.slug)) : all;
  const conteudos = wa.map((t) => ({ slug: t.slug, c: toContent(t) }));

  // Degrau 0: validação offline de TODOS. Falhou um = nada sai (nem rede, nem a chamada de listar).
  const violacoes = conteudos.map(({ slug, c }) => ({ slug, regras: validarContent(c) }));
  const reprovou = violacoes.some((x) => x.regras.length > 0);

  if (!has('--criar') && !has('--submeter')) {
    return {
      rc: reprovou ? 1 : 0,
      lines: conteudos.map(({ slug, c }, i) => linha({
        slug, language: c.language, type: c.botoes.length ? 'twilio/quick-reply' : 'twilio/text',
        variables: c.variaveis.length, buttons: c.botoes.map((b) => b.id), violacoes: violacoes[i].regras,
      })),
    };
  }
  if (reprovou) return { rc: 1, lines: violacoes.filter((x) => x.regras.length > 0).map((x) => linha({ slug: x.slug, violacoes: x.regras })) };

  if (!has('--confirmado')) return { rc: 2, lines: ['--criar/--submeter exigem --confirmado (ato humano, P-1)'] };
  const writer = new TwilioContentWriter(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, env.TEMPLATE_SUBMISSION_ENABLED);
  if (writer.indisponivel) return { rc: 3, lines: [`indisponível: ${writer.indisponivel}`] };

  // FASE 1 — criar (reversível). Qualquer falha para tudo e NÃO submete nenhum.
  const lines: string[] = [];
  const criados: { slug: string; sid: string }[] = [];
  let slugAtual = '(listar)';
  try {
    // Idempotência: `regua_*` que já existe na conta é reusado (o 1º, se houver repetido).
    const existentes = new Map<string, string>();
    for (const e of await writer.listarContents()) {
      if (e.friendlyName.startsWith('regua_') && !existentes.has(e.friendlyName)) existentes.set(e.friendlyName, e.sid);
    }
    for (const { slug, c } of conteudos) {
      slugAtual = slug;
      const reutilizado = existentes.get(slug);
      const sid = reutilizado ?? (await writer.criarContent(c)).sid;
      criados.push({ slug, sid });
      lines.push(linha({ fase: 1, slug, contentSid: sid, reutilizado: reutilizado !== undefined }));
    }
  } catch (e) {
    lines.push(linha({ erro: msg(e), slug: slugAtual, criados: criados.length, submetidos: 0 }));
    return { rc: 4, lines };
  }
  if (!has('--submeter')) return { rc: 0, lines };

  // FASE 2 — submeter à Meta (IRREVERSÍVEL), só com os Contents todos criados.
  let submetidos = 0;
  try {
    for (const { slug, sid } of criados) {
      slugAtual = slug;
      await writer.submeterParaAprovacao(sid, slug, CATEGORY);
      submetidos += 1;
      lines.push(linha({ fase: 2, slug, contentSid: sid, submetido: true }));
    }
  } catch (e) {
    lines.push(linha({ erro: msg(e), slug: slugAtual, criados: criados.length, submetidos }));
    return { rc: 5, lines };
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
