import { TEMPLATES, findTemplate, type WhatsAppTemplate } from '../reguaTemplateCatalog';
import { parseFonte, SUP40_SAUDACAO } from './fonteParser';

// SUP-40: a Meta recusa template que começa com variável (template-review). Expectativas ESCRITAS À MÃO aqui,
// independentes do `aplicaSup40` que os testes bloco-a-bloco usam — se o helper errasse, estes ainda pegariam.
const wa = TEMPLATES.filter((t): t is WhatsAppTemplate => t.medium === 'WHATSAPP');
const { blocks } = parseFonte();

describe('SUP-40: corpo WhatsApp nunca começa com variável', () => {
  it('nenhum dos 58 corpos começa com `{`', () => {
    expect(wa).toHaveLength(58);
    expect(wa.filter((t) => t.body.startsWith('{')).map((t) => t.slug)).toEqual([]);
  });

  it('exemplos literais: pt-BR `Oi, {nome}, …` e es-AR `Hola, {nome}, …`', () => {
    const pt = findTemplate({ stepCode: 'C_L2', medium: 'WHATSAPP', language: 'pt-BR', variant: 'NONE' }) as WhatsAppTemplate;
    const es = findTemplate({ stepCode: 'C_L2', medium: 'WHATSAPP', language: 'es-AR', variant: 'NONE' }) as WhatsAppTemplate;
    expect(pt.body.split('\n')[0]).toBe('Oi, {nome}, a vaga em *{localidade}* ainda está aberta.');
    expect(es.body.split('\n')[0]).toBe('Hola, {nome}, la vacante en *{localidade}* sigue abierta.');
  });

  it('26 mensagens da fonte começavam com {nome}: todas ganham a saudação do idioma e o resto da linha fica igual', () => {
    const afetadas = blocks
      .filter((b) => b.medium === 'WHATSAPP')
      .flatMap((b) => (['pt-BR', 'es-AR'] as const).map((l) => ({ b, l, fonte: b.langs[l]?.lines[0] })))
      .filter((x) => x.fonte?.startsWith('{nome}'));
    expect(afetadas).toHaveLength(26);
    for (const { b, l, fonte } of afetadas) {
      const t = findTemplate({ stepCode: b.stepCode as never, medium: 'WHATSAPP', language: l, variant: b.variant }) as WhatsAppTemplate;
      expect(t.body.split('\n')[0]).toBe(`${SUP40_SAUDACAO[l]}${fonte}`);
    }
  });
});

describe('SUP-40: botão REGUA_YES es-AR cabe nos 20 chars do quick-reply', () => {
  it('es-AR `Quiero la vacante`; pt-BR segue `Sim, quero a vaga`', () => {
    const es = findTemplate({ stepCode: 'C_L2', medium: 'WHATSAPP', language: 'es-AR', variant: 'NONE' }) as WhatsAppTemplate;
    const pt = findTemplate({ stepCode: 'C_L2', medium: 'WHATSAPP', language: 'pt-BR', variant: 'NONE' }) as WhatsAppTemplate;
    expect(es.buttons[0]).toEqual({ id: 'REGUA_YES', title: 'Quiero la vacante' });
    expect(pt.buttons[0]).toEqual({ id: 'REGUA_YES', title: 'Sim, quero a vaga' });
  });

  it('nenhum título de botão do catálogo passa de 20 chars', () => {
    expect(wa.flatMap((t) => t.buttons).filter((b) => b.title.length > 20)).toEqual([]);
  });
});
