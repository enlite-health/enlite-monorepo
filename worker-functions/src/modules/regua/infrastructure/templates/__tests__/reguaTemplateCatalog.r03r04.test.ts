import { STEP_CODES } from '../../../domain/types';
import {
  WHATSAPP_OPT_OUT_FOOTER,
  TEMPLATES,
  findTemplate,
  type EmailTemplate,
  type Language,
  type WhatsAppTemplate,
} from '../reguaTemplateCatalog';
import { aplicaSup40, parseFonte, type FonteBlock, type FonteView } from './fonteParser';

// Passo 0 (número medido manda): 55 títulos ### = 2 de preâmbulo + 53 de mensagem; Réguas 03-04 = 29 blocos.
const { headings, blocks } = parseFonte();
const r03r04 = blocks.filter((b) => b.regua === 3 || b.regua === 4);
const LANGS: Language[] = ['pt-BR', 'es-AR'];

function catalogView(b: FonteBlock, lang: Language): FonteView | undefined {
  const t = findTemplate({ stepCode: b.stepCode as never, medium: b.medium, language: lang, variant: b.variant });
  if (!t) return undefined;
  if (t.medium === 'EMAIL') return { subject: t.subject, lines: t.lines, buttons: [] };
  // O rodapé de baixa (DF-20) é a única diferença permitida: tirado antes de comparar.
  const body = t.body.endsWith(`\n\n${WHATSAPP_OPT_OUT_FOOTER[lang]}`)
    ? t.body.slice(0, -(WHATSAPP_OPT_OUT_FOOTER[lang].length + 2))
    : t.body;
  return { lines: body.split('\n'), buttons: t.buttons.map((x) => x.title) };
}

describe('fonte (Passo 0)', () => {
  it('mede 55 títulos ### e 29 blocos de mensagem nas Réguas 03-04', () => {
    expect(headings).toBe(55);
    expect(blocks).toHaveLength(53);
    expect(r03r04).toHaveLength(29);
  });
});

describe('catálogo R03+R04 igual à fonte, bloco a bloco, salvo SUP-40 [E109]', () => {
  it.each(r03r04.map((b) => [b.heading, b] as const))('%s', (_h, b) => {
    const got = Object.fromEntries(LANGS.map((l) => [l, catalogView(b, l)]));
    const want = Object.fromEntries(LANGS.map((l) => [l, aplicaSup40(b.langs[l], b.medium, l)]));
    expect(got).toEqual(want);
  });
});

describe('cobertura de passos R03-R04', () => {
  const COM_TEXTO = ['P0', 'P_L1', 'P_L2', 'P_L3', 'P_L4', 'P_E', 'OK', 'S0', 'S2', 'S2R', 'S3', 'S4_24H', 'S4_15M', 'S4B'] as const;
  const TIMERS = ['P_SIG_24H', 'P_SIG_48H', 'S2_END', 'S4B_END']; // SUP-22: medium TIMER, sem entrada
  const SEM_TEXTO_NA_FONTE = ['S1B']; // a fonte não tem bloco para o passo; texto não se inventa

  it('todo StepCode com mensagem tem entrada nos 2 idiomas', () => {
    const missing = COM_TEXTO.filter((s) => !TEMPLATES.some((t) => t.stepCode === s && t.language === 'pt-BR') || !TEMPLATES.some((t) => t.stepCode === s && t.language === 'es-AR'));
    expect(missing).toEqual([]);
    expect([...COM_TEXTO, ...TIMERS, ...SEM_TEXTO_NA_FONTE].every((s) => (STEP_CODES as readonly string[]).includes(s))).toBe(true);
  });

  it('passo-timer e passo sem bloco na fonte não têm entrada (SUP-22)', () => {
    expect(TEMPLATES.filter((t) => [...TIMERS, ...SEM_TEXTO_NA_FONTE].includes(t.stepCode))).toEqual([]);
  });

  it('SUP-23: S2_RE/S3_RE/S4_24H_RE/S4_15M_RE resolvem para o texto do passo de origem', () => {
    const q = (stepCode: string, medium: 'WHATSAPP' | 'EMAIL') =>
      findTemplate({ stepCode: stepCode as never, medium, language: 'es-AR', variant: 'NONE' });
    for (const medium of ['WHATSAPP', 'EMAIL'] as const) {
      expect(q('S2_RE', medium)).toBe(q('S2', medium));
      expect(q('S3_RE', medium)).toBe(q('S3', medium));
      expect(q('S4_24H_RE', medium)).toBe(q('S4_24H', medium));
      expect(q('S4_15M_RE', medium)).toBe(q('S4_15M', medium));
      expect(q('S2_RE', medium)).toBeDefined();
    }
  });

  it('P-L3 WhatsApp tem as variantes A e B; o e-mail do P-L3 é único (NONE)', () => {
    const t = (variant: 'A' | 'B', medium: 'WHATSAPP' | 'EMAIL') => findTemplate({ stepCode: 'P_L3', medium, language: 'pt-BR', variant });
    expect((t('A', 'WHATSAPP') as WhatsAppTemplate).slug).toBe('regua_p_l3_a_pt_br');
    expect((t('B', 'WHATSAPP') as WhatsAppTemplate).slug).toBe('regua_p_l3_b_pt_br');
    expect(t('A', 'EMAIL')).toBe(t('B', 'EMAIL'));
    // E060: o slug que o outbox recebe para a variante B em es-AR (a variante nasce no domínio, na abertura da R03)
    const b = findTemplate({ stepCode: 'P_L3', medium: 'WHATSAPP', language: 'es-AR', variant: 'B' }) as WhatsAppTemplate;
    expect(b.slug).toBe('regua_p_l3_b_es_ar');
  });
});

describe('baixa (DF-13/DF-20) nas Réguas 03-04', () => {
  const r34 = TEMPLATES.filter((t) => /^(P0|P_L[1-4]|P_E|OK|S0|S2R?|S3|S4_24H|S4_15M|S4B)$/.test(t.stepCode));
  const em = r34.filter((t): t is EmailTemplate => t.medium === 'EMAIL');
  const wa = r34.filter((t): t is WhatsAppTemplate => t.medium === 'WHATSAPP');

  it('os 29 blocos da fonte e os 4 agrupados da spec 137 viram 66 entradas (2 idiomas)', () => {
    expect(r34).toHaveLength(66);
    expect(em).toHaveLength(32); // 16 blocos de e-mail × 2 idiomas
    expect(wa).toHaveLength(34); // 17 blocos de WhatsApp × 2 idiomas (P-L3 tem A e B)
  });

  it('todo e-mail tem {link_baixa} no HTML e em links[]', () => {
    expect(em.length).toBeGreaterThan(0);
    expect(em.filter((t) => !t.html.includes('{link_baixa}') || !t.links.includes('{link_baixa}'))).toEqual([]);
  });

  it('todo WhatsApp termina com o rodapé de baixa do seu idioma', () => {
    expect(wa.length).toBeGreaterThan(0);
    expect(wa.filter((t) => !t.body.endsWith(`\n\n${WHATSAPP_OPT_OUT_FOOTER[t.language]}`))).toEqual([]);
  });

  it('link do botão do e-mail (variável) vira <a href> e entra em links[]', () => {
    const t = findTemplate({ stepCode: 'P_L1', medium: 'EMAIL', language: 'es-AR', variant: 'NONE' }) as EmailTemplate;
    expect(t.html).toContain('<a href="{link_prescreening}"');
    expect(t.links).toEqual(['{link_prescreening}', '{link_baixa}']);
  });
});
