import { TEMPLATES, type Language, type ReguaTemplate } from '../reguaTemplateCatalog';

// SUP-39: toda mensagem existe em todos os idiomas com a MESMA forma — mesmo nº de linhas, as mesmas variáveis
// em cada linha, os mesmos botões/links. Morre se um idioma perder (ou duplicar) uma linha que o outro tem.
// Compara cada idioma com o primeiro, então um 3º idioma entra sem mudar o teste.
const LANGS = [...new Set(TEMPLATES.map((t) => t.language))] as Language[];

const varsOf = (s: string): string[] => [...new Set([...s.matchAll(/\{([a-z_0-9]+)\}/g)].map((m) => m[1]))].sort();

function shape(t: ReguaTemplate) {
  if (t.medium === 'EMAIL') {
    return { subjectVars: varsOf(t.subject), lineVars: t.lines.map(varsOf), links: t.links };
  }
  return { lineVars: t.body.split('\n').map(varsOf), buttons: t.buttons.map((b) => b.id) };
}

const groups = new Map<string, ReguaTemplate[]>();
for (const t of TEMPLATES) {
  const k = `${t.stepCode}/${t.medium}/${t.variant}`;
  groups.set(k, [...(groups.get(k) ?? []), t]);
}

describe('paridade entre idiomas (SUP-39)', () => {
  it('há 2+ idiomas e toda mensagem existe em todos eles', () => {
    expect(LANGS.length).toBeGreaterThanOrEqual(2);
    expect([...groups].filter(([, ts]) => ts.length !== LANGS.length).map(([k]) => k)).toEqual([]);
  });

  it.each([...groups.entries()])('%s: mesmas linhas, variáveis e botões em todos os idiomas', (_k, ts) => {
    const [base, ...rest] = ts;
    for (const t of rest) expect({ [t.language]: shape(t) }).toEqual({ [t.language]: shape(base) });
  });
});
