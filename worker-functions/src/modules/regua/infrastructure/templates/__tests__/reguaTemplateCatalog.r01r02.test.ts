import { STEP_CODES } from '../../../domain/types';
import {
  WHATSAPP_OPT_OUT_FOOTER,
  EMAIL_OPT_OUT_LINK,
  TEMPLATES,
  findTemplate,
  languageForCountry,
  resolveLocalidade,
  textStepOf,
  type EmailTemplate,
  type Language,
  type WhatsAppTemplate,
} from '../reguaTemplateCatalog';
import { aplicaSup40, parseFonte, type FonteBlock, type FonteView } from './fonteParser';

// Passo 0 da Fase 3: o número medido manda (spec dizia 59; `grep -c '^### '` mede 55 = 2 de preâmbulo + 53 de mensagem).
const { headings, blocks } = parseFonte();
const r01r02 = blocks.filter((b) => b.regua <= 2);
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
  it('mede 55 títulos ### e 24 blocos de mensagem nas Réguas 01-02', () => {
    expect(headings).toBe(55);
    expect(blocks).toHaveLength(53);
    expect(r01r02).toHaveLength(24);
  });
});

// SUP-39: única divergência permitida da fonte — a mensagem completa nos dois idiomas, sem as falhas da cópia.
// Texto fixado aqui; a forma (linhas/variáveis/botões) igual entre idiomas é do reguaTemplateCatalog.paridade.test.ts.
const SUP39: Record<string, Partial<Record<Language, FonteView>>> = {
  'T1/WHATSAPP/NONE': {
    'pt-BR': {
      lines: [
        'Oi, {nome}! Sua candidatura na vaga {codigo_vaga} está quase pronta, só falta:',
        '👉 {item_pendente}', // a fonte repete esta linha
        'Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}.',
        'Assim que salvar, sua candidatura volta para a avaliação.',
        'Precisa de ajuda? É só responder esta mensagem',
      ],
      buttons: [],
    },
  },
  'T1B/WHATSAPP/NONE': {
    'es-AR': {
      lines: [
        'Hola, {nome}, solo falta {item_pendente} en tu registro para que tus postulaciones sigan.', // SUP-40: saudação
        '¿Qué tal si seguís desde donde lo dejaste?', // falta na fonte es
        '👉 {item_pendente}', // falta na fonte es
        'Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}.',
        'Apenas guardes, tu postulación vuelve a evaluación.',
        '¿Necesitás ayuda? Solo tenés que responder este mensaje',
        'Cuanto antes termines, antes elegís tu horario de encuadre.', // falta na fonte es
      ],
      buttons: [],
    },
  },
};

describe('catálogo R01+R02 igual à fonte, bloco a bloco, salvo SUP-39 e SUP-40 [E109]', () => {
  it.each(r01r02.map((b) => [b.heading, b] as const))('%s', (_h, b) => {
    const fix = SUP39[`${b.stepCode}/${b.medium}/${b.variant}`] ?? {};
    const got = Object.fromEntries(LANGS.map((l) => [l, catalogView(b, l)]));
    const want = Object.fromEntries(LANGS.map((l) => [l, fix[l] ?? aplicaSup40(b.langs[l], b.medium, l)]));
    expect(got).toEqual(want);
  });

  it('cada exceção SUP-39 de fato difere da fonte (a lista não guarda exceção morta)', () => {
    const stale = Object.entries(SUP39).flatMap(([k, langs]) => {
      const b = r01r02.find((x) => `${x.stepCode}/${x.medium}/${x.variant}` === k)!;
      return Object.entries(langs).filter(([l, v]) => JSON.stringify(v) === JSON.stringify(b.langs[l as Language])).map(([l]) => `${k}/${l}`);
    });
    expect(stale).toEqual([]);
  });
});

describe('cobertura de passos', () => {
  const R01R02 = ['C0', 'C_L1', 'C_L2', 'C_L2_YES', 'C_E', 'R', 'T1', 'T1B', 'T2', 'T3', 'F'] as const;
  const TIMERS = ['T3']; // SUP-22: medium TIMER, sem entrada

  it('todo StepCode das Réguas 01-02 com mensagem tem entrada WhatsApp ou e-mail nos 2 idiomas', () => {
    const missing = R01R02.filter((s) => !TIMERS.includes(s)).filter(
      (s) => !TEMPLATES.some((t) => t.stepCode === s),
    );
    expect(missing).toEqual([]);
    expect(R01R02.every((s) => (STEP_CODES as readonly string[]).includes(s))).toBe(true);
  });

  it('SUP-27: C_L2_YES usa literal a linha do link do C0 variante A, sem botões', () => {
    const c0 = r01r02.find((b) => b.stepCode === 'C0' && b.medium === 'WHATSAPP' && b.variant === 'A')!;
    for (const l of LANGS) {
      const linhaLink = c0.langs[l]!.lines.find((x) => x.includes('{link_vaga}'))!;
      const t = findTemplate({ stepCode: 'C_L2_YES', medium: 'WHATSAPP', language: l, variant: 'NONE' }) as WhatsAppTemplate;
      expect(t.body).toBe(`${linhaLink}\n\n${WHATSAPP_OPT_OUT_FOOTER[l]}`);
      expect(t.buttons).toEqual([]);
    }
  });

  it('passo-timer não tem entrada (SUP-22)', () => {
    expect(TEMPLATES.filter((t) => TIMERS.includes(t.stepCode))).toEqual([]);
  });

  it('SUP-23: S2_RE/S3_RE/S4_24H_RE/S4_15M_RE usam o texto do passo de origem', () => {
    expect([textStepOf('S2_RE'), textStepOf('S3_RE'), textStepOf('S4_24H_RE'), textStepOf('S4_15M_RE')]).toEqual([
      'S2', 'S3', 'S4_24H', 'S4_15M',
    ]);
    expect(textStepOf('C0')).toBe('C0');
  });
});

describe('baixa (DF-13/DF-20): exceção declarada ao literal', () => {
  const wa = TEMPLATES.filter((t): t is WhatsAppTemplate => t.medium === 'WHATSAPP');
  const em = TEMPLATES.filter((t): t is EmailTemplate => t.medium === 'EMAIL');

  it('rodapé literal da mig 244 em es-AR e todo WhatsApp termina com o rodapé do seu idioma', () => {
    expect(WHATSAPP_OPT_OUT_FOOTER['es-AR']).toBe('_Si no querés recibir más mensajes, respondé BAJA._');
    expect(wa.length).toBeGreaterThan(0);
    expect(wa.filter((t) => !t.body.endsWith(`\n\n${WHATSAPP_OPT_OUT_FOOTER[t.language]}`))).toEqual([]);
  });

  it('todo e-mail tem {link_baixa} no HTML e em links[]', () => {
    expect(em.length).toBeGreaterThan(0);
    expect(em.filter((t) => !t.html.includes('{link_baixa}') || !t.links.includes('{link_baixa}'))).toEqual([]);
    expect(EMAIL_OPT_OUT_LINK['es-AR']).toBeTruthy();
  });

  it('html escapa o texto e põe cada link do e-mail em um <a href>', () => {
    const t = findTemplate({ stepCode: 'T1', medium: 'EMAIL', language: 'es-AR', variant: 'NONE' }) as EmailTemplate;
    expect(t.html).toContain('Mi perfil &gt; {secao}');
    expect(t.html).toContain('<a href="https://app.enlite.health"');
    expect(t.links).toEqual(['https://app.enlite.health', '{link_baixa}']);
  });
});

describe('WhatsApp: slug, variáveis e botões (DF-11)', () => {
  const wa = TEMPLATES.filter((t): t is WhatsAppTemplate => t.medium === 'WHATSAPP');

  it('slugs únicos, minúsculos e aceitos pelo Content API', () => {
    const slugs = wa.map((t) => t.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs.filter((s) => !/^regua_[a-z0-9_]+$/.test(s))).toEqual([]);
  });

  it('vars lista as variáveis do corpo na ordem em que aparecem, sem repetir', () => {
    const t = findTemplate({ stepCode: 'C0', medium: 'WHATSAPP', language: 'pt-BR', variant: 'A' }) as WhatsAppTemplate;
    expect(t.vars).toEqual(['nome', 'localidade', 'tipo_servico', 'turnos', 'data_inicio', 'link_vaga']);
    expect(t.slug).toBe('regua_c0_a_pt_br');
  });

  it('botões levam o payload estático da DF-11', () => {
    const c0 = findTemplate({ stepCode: 'C0', medium: 'WHATSAPP', language: 'es-AR', variant: 'A' }) as WhatsAppTemplate;
    const l2 = findTemplate({ stepCode: 'C_L2', medium: 'WHATSAPP', language: 'pt-BR', variant: 'NONE' }) as WhatsAppTemplate;
    const r = findTemplate({ stepCode: 'R', medium: 'WHATSAPP', language: 'pt-BR', variant: 'NONE' }) as WhatsAppTemplate;
    expect(c0.buttons).toEqual([
      { id: 'REGUA_APPLY', title: 'Quiero postularme' },
      { id: 'REGUA_DECLINE', title: 'Declinar' },
    ]);
    expect(l2.buttons).toEqual([
      { id: 'REGUA_YES', title: 'Sim, quero a vaga' },
      { id: 'REGUA_DECLINE', title: 'Declinar' },
    ]);
    expect(r.buttons).toEqual([]); // motivos vão como "1 - Horário" no texto
  });
});

describe('busca no catálogo', () => {
  it('e-mail com variante A/B cai na entrada NONE; URGENT tem entrada própria', () => {
    const a = findTemplate({ stepCode: 'C0', medium: 'EMAIL', language: 'pt-BR', variant: 'A' }) as EmailTemplate;
    const none = findTemplate({ stepCode: 'C0', medium: 'EMAIL', language: 'pt-BR', variant: 'NONE' }) as EmailTemplate;
    const urg = findTemplate({ stepCode: 'C0', medium: 'EMAIL', language: 'pt-BR', variant: 'URGENT' }) as EmailTemplate;
    expect(a.subject).toBe('Nova vaga perto de você em {localidade}');
    expect(a).toBe(none);
    expect(urg.subject).toBe('🔴 Vaga urgente em {localidade}');
  });

  it('passo sem entrada devolve undefined', () => {
    expect(findTemplate({ stepCode: 'T3', medium: 'WHATSAPP', language: 'pt-BR', variant: 'NONE' })).toBeUndefined();
  });
});

describe('idioma por país (DF-9) [E109]', () => {
  it.each([
    ['AR', 'es-AR'],
    ['BR', 'pt-BR'],
    ['CL', 'pt-BR'],
    [null, 'pt-BR'],
    [undefined, 'pt-BR'],
  ])('country=%s → %s', (country, lang) => {
    expect(languageForCountry(country)).toBe(lang);
  });
});

describe('{localidade} nunca recebe endereço completo (CA-11)', () => {
  it('com address_formatted preenchido, usa o bairro', () => {
    expect(
      resolveLocalidade({ neighborhood: 'Palermo', city: 'CABA', address_formatted: 'Av Santa Fe 1234, CABA' }),
    ).toBe('Palermo');
  });
  it('sem bairro, usa a cidade', () => {
    expect(resolveLocalidade({ neighborhood: null, city: 'CABA', address_formatted: 'Av Santa Fe 1234, CABA' })).toBe('CABA');
  });
  it('só com endereço completo, devolve null (nunca o endereço)', () => {
    expect(resolveLocalidade({ neighborhood: ' ', city: null, address_formatted: 'Av Santa Fe 1234, CABA' })).toBeNull();
  });
});
