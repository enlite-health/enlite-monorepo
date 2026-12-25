// Catálogo de mensagens da régua (spec 123, DF-9/DF-11/DF-13/DF-20): passo × meio × idioma × variante.
// O TEXTO mora em reguaCatalogR0*.ts (copiado da `fonte/`); aqui só a montagem: rodapé de baixa, slug, vars, HTML, busca.
// (Arquivos de dados separados pela regra de 400 linhas por arquivo.)
import type { Medium, StepCode, Variant } from '../../domain/types';
import { R01_BLOCKS } from './reguaCatalogR01';
import { R02_BLOCKS } from './reguaCatalogR02';
import { R03_BLOCKS } from './reguaCatalogR03';
import { R04_BLOCKS } from './reguaCatalogR04';
import type { EmailTemplate, Language, RawBlock, ReguaTemplate, WhatsAppTemplate } from './reguaCatalogTypes';

export type { EmailTemplate, Language, ReguaButton, ReguaTemplate, WhatsAppTemplate } from './reguaCatalogTypes';

const LANGUAGES: Language[] = ['pt-BR', 'es-AR'];

/**
 * DF-20: exceção declarada ao texto literal da fonte. es-AR é literal de migrations/244_swap_vacancy_templates_optout_footer.sql:4.
 * O pt-BR segue o mesmo molde (a 244 não tem versão pt; "responda SAIR" é o da DF-20).
 */
export const WHATSAPP_OPT_OUT_FOOTER: Record<Language, string> = {
  'es-AR': '_Si no querés recibir más mensajes, respondé BAJA._',
  'pt-BR': '_Se você não quiser receber mais mensagens, responda SAIR._',
};

/** DF-13/DF-20: rótulo do link de baixa que todo e-mail leva; o destino é `{link_baixa}` (rota pública com token). */
export const EMAIL_OPT_OUT_LINK: Record<Language, string> = {
  'es-AR': 'Dejar de recibir mensajes',
  'pt-BR': 'Deixar de receber mensagens',
};

// SUP-23: a reoferta/reagendamento manda o MESMO texto do passo de origem (código distinto só por causa do UNIQUE).
const TEXT_ORIGIN: Partial<Record<StepCode, StepCode>> = {
  S2_RE: 'S2',
  S3_RE: 'S3',
  S4_24H_RE: 'S4_24H',
  S4_15M_RE: 'S4_15M',
};

export function textStepOf(stepCode: StepCode): StepCode {
  return TEXT_ORIGIN[stepCode] ?? stepCode;
}

/** DF-9: `workers.country='AR'` → es-AR; qualquer outro valor (ou vazio) → pt-BR. */
export function languageForCountry(country: string | null | undefined): Language {
  return country === 'AR' ? 'es-AR' : 'pt-BR';
}

/**
 * CA-11: `{localidade}` é bairro, senão cidade — nunca o endereço completo. `address_formatted` entra no tipo
 * só para deixar explícito que é ignorado de propósito.
 */
export function resolveLocalidade(addr: {
  neighborhood?: string | null;
  city?: string | null;
  address_formatted?: string | null;
}): string | null {
  return addr.neighborhood?.trim() || addr.city?.trim() || null;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const P_STYLE = "margin:0 0 12px;font-size:15px;line-height:1.5;color:#222;";
const BTN_STYLE = 'display:inline-block;padding:10px 18px;background:#7B2D8E;color:#fff;text-decoration:none;border-radius:6px;';
const LINK_STYLE = 'color:#7B2D8E;';

const TAGGED = /^(.*?)((?:\[(?:Botão|Botón|Link): [^\]]+\]\s*)+)→\s*(\S+)$/;

function renderLine(line: string): string {
  const m = line.match(TAGGED);
  if (!m) return `<p style="${P_STYLE}">${esc(line)}</p>`;
  const [, prefix, tags, href] = m;
  const anchors = [...tags.matchAll(/\[(Botão|Botón|Link): ([^\]]+)\]/g)]
    .map(([, kind, label]) => `<a href="${href}" style="${kind === 'Link' ? LINK_STYLE : BTN_STYLE}">${esc(label)}</a>`)
    .join(' ');
  return `<p style="${P_STYLE}">${esc(prefix)}${anchors}</p>`;
}

function buildEmail(b: RawBlock, language: Language): EmailTemplate {
  const { subject = '', lines } = b[language];
  const links = lines.map((l) => l.match(TAGGED)?.[3]).filter((x): x is string => !!x);
  const baixa = `<p style="${P_STYLE}font-size:12px;"><a href="{link_baixa}" style="${LINK_STYLE}">${esc(EMAIL_OPT_OUT_LINK[language])}</a></p>`;
  const html =
    '<!DOCTYPE html><html><head><meta charset="utf-8"></head>' +
    `<body style="margin:0;padding:24px;font-family:'Poppins',Arial,sans-serif;background:#FFF9FC;">${lines.map(renderLine).join('')}${baixa}</body></html>`;
  return {
    medium: 'EMAIL', stepCode: b.stepCode, variant: b.variant, language, subject, lines, html,
    links: [...new Set([...links, '{link_baixa}'])],
  };
}

/** Placeholder `{nome}` do catálogo (com dígitos: `{data_1}`). Fonte única: extração de vars e troca por `{{n}}` no script. */
export const VAR_PLACEHOLDER = /\{([a-z_0-9]+)\}/g;

function buildWhatsApp(b: RawBlock, language: Language): WhatsAppTemplate {
  const { lines, buttons = [] } = b[language];
  const text = lines.join('\n'); // cada linha da fonte vira uma linha da mensagem
  const slug = ['regua', b.stepCode.toLowerCase(), b.variant === 'NONE' ? '' : b.variant.toLowerCase(), language.toLowerCase().replace('-', '_')]
    .filter(Boolean)
    .join('_');
  const vars = [...new Set([...text.matchAll(VAR_PLACEHOLDER)].map((m) => m[1]))];
  return {
    medium: 'WHATSAPP', stepCode: b.stepCode, variant: b.variant, language, slug, vars,
    body: `${text}\n\n${WHATSAPP_OPT_OUT_FOOTER[language]}`, buttons,
  };
}

export const TEMPLATES: ReguaTemplate[] = [...R01_BLOCKS, ...R02_BLOCKS, ...R03_BLOCKS, ...R04_BLOCKS].flatMap((b) =>
  LANGUAGES.map((l) => (b.medium === 'EMAIL' ? buildEmail(b, l) : buildWhatsApp(b, l))),
);

const key = (step: StepCode, medium: Medium, language: Language, variant: Variant): string => `${step}|${medium}|${language}|${variant}`;
const INDEX = new Map(TEMPLATES.map((t) => [key(t.stepCode, t.medium, t.language, t.variant), t]));

export type TemplateQuery = { stepCode: StepCode; medium: Medium; language: Language; variant: Variant };

/**
 * Entrada do passo. A variante pedida vale se existir; senão cai em NONE (o e-mail não tem A/B: a variante do
 * domínio vale para os dois meios, mas só o WhatsApp muda de texto). Passo-timer ou sem texto → undefined.
 */
export function findTemplate(q: TemplateQuery): ReguaTemplate | undefined {
  const step = textStepOf(q.stepCode);
  return INDEX.get(key(step, q.medium, q.language, q.variant)) ?? INDEX.get(key(step, q.medium, q.language, 'NONE'));
}
