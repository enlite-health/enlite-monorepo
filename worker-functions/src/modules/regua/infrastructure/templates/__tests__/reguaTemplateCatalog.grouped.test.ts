import { TEMPLATES, WHATSAPP_OPT_OUT_FOOTER, findTemplate, type EmailTemplate, type WhatsAppTemplate } from '../reguaTemplateCatalog';

// Text approved by Gabriel on 28/12/2026 (spec 137 §9.3): same pattern as the current messages, no emoji.
const APPROVED = {
  'P0|es-AR': [
    '¡Recibimos tu inscripción, {nome}! Tenés {n_vagas} cuestionarios pendientes.',
    'Próximo paso: responder el de la vacante {codigo_vaga}, de unos 10 minutos.',
    'Empezá acá: {link_prescreening}',
    'Cuando lo termines, te mandamos el siguiente.',
  ],
  'P0|pt-BR': [
    'Recebemos sua inscrição, {nome}! Você tem {n_vagas} questionários pendentes.',
    'Próximo passo: responder o da vaga {codigo_vaga}, de cerca de 10 minutos.',
    'Comece aqui: {link_prescreening}',
    'Quando você terminar, enviamos o próximo.',
  ],
  'P_L1|es-AR': [
    '¡{nome}, falta poco! Tu cuestionario de la vacante {codigo_vaga} quedó por la mitad. Es el primero de {n_vagas} pendientes.',
    'Seguís exactamente desde donde lo dejaste: {link_prescreening}',
  ],
  'P_L1|pt-BR': [
    'Oi, {nome}, falta pouco! Seu questionário da vaga {codigo_vaga} ficou pela metade. É o primeiro de {n_vagas} pendentes.',
    'Você continua exatamente de onde parou: {link_prescreening}',
  ],
} as const;
const find = (key: string, medium: 'WHATSAPP' | 'EMAIL') => {
  const [stepCode, language] = key.split('|');
  return findTemplate({ stepCode: stepCode as never, language: language as never, medium, variant: 'MULTI' });
};

describe('grouped blocks of the R03 (spec 137)', () => {
  it.each(Object.entries(APPROVED))('%s: the WhatsApp is the approved text, line by line', (key, lines) => {
    const t = find(key, 'WHATSAPP') as WhatsAppTemplate;
    expect(t.variant).toBe('MULTI');
    expect(t.body).toBe(`${lines.join('\n')}\n\n${WHATSAPP_OPT_OUT_FOOTER[t.language]}`);
  });

  it.each(Object.keys(APPROVED))('%s: the e-mail is grouped and has the button of the questionnaire', (key) => {
    const t = find(key, 'EMAIL') as EmailTemplate;
    expect(t.variant).toBe('MULTI');
    expect(t.html).toContain('{n_vagas}');
    expect(t.links).toContain('{link_prescreening}');
  });

  it('no emoji in the 8 grouped entries', () => {
    const grouped = TEMPLATES.filter((t) => t.variant === 'MULTI' && ['P0', 'P_L1'].includes(t.stepCode));
    expect(grouped).toHaveLength(8);
    expect(grouped.filter((t) => /\p{Extended_Pictographic}/u.test(JSON.stringify(t)))).toEqual([]);
  });
});
