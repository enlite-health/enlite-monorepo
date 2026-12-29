/**
 * Script de templates da régua (SUP-13): dry-run sem rede; criar/submeter só com --confirmado + flag.
 * Zero rede real: `global.fetch` é um roteador falso (GET lista / POST cria / POST aprova).
 */
import { main, toContent, validarContent } from '../regua-templates';
import { TEMPLATES } from '../../src/modules/regua/infrastructure/templates/reguaTemplateCatalog';

const WA = TEMPLATES.filter((t) => t.medium === 'WHATSAPP');
// SUP-40: o catálogo real passa na validação offline (saudação antes de {nome}, botão es-AR de 17 chars), então os fluxos
// de criar/submeter rodam com os próprios 62 — sem o remendo de teste que existia antes.
const VALIDOS = WA;
const LIGADO = { TWILIO_ACCOUNT_SID: 'ACfake', TWILIO_AUTH_TOKEN: 'tokenfake', TEMPLATE_SUBMISSION_ENABLED: 'true' };

let espiao: jest.Mock;
type Call = { url: string; method: string; body?: any };
const chamadas = (): Call[] => espiao.mock.calls.map(([url, init]) => ({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined }));
const criacoes = () => chamadas().filter((c) => c.method === 'POST' && c.url.endsWith('/v1/Content'));
const submissoes = () => chamadas().filter((c) => c.url.includes('/ApprovalRequests/whatsapp'));

/** Roteador de rede falso. `falhaNaCriacao` = nº (1-based) da criação que devolve 400; `existentes` = lista da conta. */
function rede(o: { existentes?: { sid: string; friendly_name: string }[]; falhaNaCriacao?: number } = {}) {
  let n = 0;
  const res = (ok: boolean, status: number, json: unknown, text = '') => ({ ok, status, json: async () => json, text: async () => text });
  espiao = jest.fn(async (url: string, init?: { method?: string }) => {
    const u = String(url);
    if (!init?.method || init.method === 'GET') return res(true, 200, { contents: o.existentes ?? [], meta: { next_page_url: null } });
    if (u.includes('/ApprovalRequests/')) return res(true, 201, {});
    n += 1;
    if (n === o.falhaNaCriacao) return res(false, 400, {}, '{"code":92004}');
    return res(true, 201, { sid: `HX${String(n).padStart(3, '0')}` });
  });
  global.fetch = espiao as unknown as typeof fetch;
}

beforeEach(() => rede());
afterEach(() => { jest.restoreAllMocks(); });

describe('regua-templates --dry-run (padrão)', () => {
  it('imprime 1 linha JSON por slug WhatsApp e faz 0 chamadas de rede', async () => {
    const r = await main([], {});
    expect(WA.length).toBeGreaterThan(0);
    expect(r.lines).toHaveLength(WA.length);
    expect(espiao).toHaveBeenCalledTimes(0);
    const l = JSON.parse(r.lines[0]);
    expect(Object.keys(l).sort()).toEqual(['buttons', 'language', 'slug', 'type', 'variables', 'violacoes']);
  });

  it('type é quick-reply só nos passos com botão, e os ids são os REGUA_* da DF-11', async () => {
    const r = await main(['--dry-run'], {});
    const rows = r.lines.map((x) => JSON.parse(x));
    const comBotao = rows.filter((x) => x.type === 'twilio/quick-reply');
    expect(comBotao.length).toBeGreaterThan(0);
    comBotao.forEach((x) => x.buttons.forEach((id: string) => expect(id).toMatch(/^REGUA_/)));
    rows.filter((x) => x.type === 'twilio/text').forEach((x) => expect(x.buttons).toEqual([]));
    expect(new Set(rows.map((x) => x.slug)).size).toBe(rows.length);
  });

  it('rc 0 sse nenhum dos 62 traz violação (o dry-run aponta o que o catálogo real viola)', async () => {
    const r = await main([], {});
    const rows = r.lines.map((x) => JSON.parse(x));
    expect(r.rc).toBe(rows.some((x) => x.violacoes.length > 0) ? 1 : 0);
    expect(rows.map((x) => x.violacoes)).toEqual(WA.map((t) => validarContent(toContent(t))));
  });

  it('SUP-40: o catálogo REAL passa — rc 0, 62 linhas, 0 violação', async () => {
    const r = await main([], {});
    expect(r.rc).toBe(0);
    expect(r.lines).toHaveLength(62);
    expect(r.lines.map((x) => JSON.parse(x).violacoes).flat()).toEqual([]);
  });

  it('SUP-40: sabotagem — template cujo corpo volta a começar com {nome} reprova o dry-run (rc 1, variavel_no_inicio)', async () => {
    const t = WA.find((x) => x.body.startsWith('Oi, {nome}, '))!;
    const r = await main([], {}, [{ ...t, body: t.body.replace('Oi, {nome}, ', '{nome}, ') }]);
    expect(r.rc).toBe(1);
    expect(r.lines.join('\n')).toContain('variavel_no_inicio');
  });
});

describe('regua-templates --criar / --submeter', () => {
  it('--criar sem --confirmado sai rc≠0 e 0 chamadas', async () => {
    const r = await main(['--criar'], LIGADO, VALIDOS);
    expect(r.rc).toBe(2);
    expect(espiao).toHaveBeenCalledTimes(0);
  });

  it('--submeter sem --confirmado sai rc≠0 e 0 chamadas', async () => {
    const r = await main(['--submeter'], LIGADO, VALIDOS);
    expect(r.rc).toBe(2);
    expect(espiao).toHaveBeenCalledTimes(0);
  });

  it('--confirmado sem a flag TEMPLATE_SUBMISSION_ENABLED sai rc≠0 e 0 chamadas', async () => {
    const r = await main(['--criar', '--confirmado'], { ...LIGADO, TEMPLATE_SUBMISSION_ENABLED: undefined }, VALIDOS);
    expect(r.rc).toBe(3);
    expect(espiao).toHaveBeenCalledTimes(0);
  });

  it('--criar --confirmado envia 1 Content por slug, com quick-reply e ids DF-11 nos passos com botão', async () => {
    const r = await main(['--criar', '--confirmado'], LIGADO, VALIDOS);
    expect(r.rc).toBe(0);
    expect(criacoes()).toHaveLength(WA.length);
    const bodies = criacoes().map((c) => c.body);
    const esperadoComBotao = WA.filter((t) => t.buttons.length > 0);
    const qr = bodies.filter((b) => b.types['twilio/quick-reply']);
    expect(qr).toHaveLength(esperadoComBotao.length);
    qr.forEach((b) => b.types['twilio/quick-reply'].actions.forEach((a: { id: string }) => expect(a.id).toMatch(/^REGUA_/)));
    // {nome} do catálogo virou {{n}} do Twilio
    bodies.forEach((b) => expect(JSON.stringify(b.types)).not.toMatch(/\{[a-z_]+\}/));
    criacoes().forEach((c) => expect(c.url).toContain('/v1/Content'));
  });

  it('--criar --submeter --confirmado cria os 62 e depois submete os 62', async () => {
    const r = await main(['--criar', '--submeter', '--confirmado'], LIGADO, VALIDOS);
    expect(r.rc).toBe(0);
    expect(criacoes()).toHaveLength(WA.length);
    expect(submissoes()).toHaveLength(WA.length);
  });

  it('--slugs creates and submits only the ones named: the approved ones are not sent to Meta again', async () => {
    const novos = ['regua_p0_multi_es_ar', 'regua_p_l1_multi_es_ar'];
    const r = await main(['--criar', '--submeter', '--confirmado', `--slugs=${novos.join(',')}`], LIGADO);
    expect(r.rc).toBe(0);
    expect(criacoes().map((c) => c.body.friendly_name)).toEqual(novos);
    expect(submissoes()).toHaveLength(2);
  });

  it.each([[['--slugs', 'regua_p0_multi_es_ar']], [['--slugs']], [['--slug=regua_p0_multi_es_ar']]])('misspelled filter %j: nothing goes out, instead of every template', async (args) => {
    const r = await main(['--criar', '--submeter', '--confirmado', ...args], LIGADO);
    expect(r.rc).toBe(2);
    expect(r.lines[0]).toContain('argumento desconhecido');
  });

  it('--slugs with a name that is not in the catalog: nothing goes out', async () => {
    const r = await main(['--criar', '--submeter', '--confirmado', '--slugs=regua_p0_multi_es_ar,regua_typo'], LIGADO);
    expect(r).toEqual({ rc: 2, lines: ['slug fora do catálogo: regua_typo'] });
    expect(chamadas()).toHaveLength(0);
  });
});

describe('idioma: a Twilio quer underscore (92004 Invalid language code: pt-BR)', () => {
  it('o payload enviado usa pt_BR / es_AR, nunca hífen', async () => {
    await main(['--criar', '--confirmado'], LIGADO, VALIDOS);
    const langs = new Set(criacoes().map((c) => c.body.language));
    expect([...langs].sort()).toEqual(['es_AR', 'pt_BR']);
  });

  it('é derivado (hífen → underscore), não um if por idioma: `en-US` → `en_US`, `en` → `en`', () => {
    const base = WA[0];
    expect(toContent({ ...base, language: 'en-US' as never }).language).toBe('en_US');
    expect(toContent({ ...base, language: 'en' as never }).language).toBe('en');
  });
});

describe('validação ANTES da rede (falha = nada é enviado)', () => {
  const comBotao = VALIDOS.find((t) => t.buttons.length > 0)!;
  const ruim = { ...comBotao, buttons: [{ ...comBotao.buttons[0], title: 'x'.repeat(21) }] };

  it('botão de 21 chars reprova: rc≠0, aponta o slug e a regra, 0 chamadas de rede (nem a de listar)', async () => {
    const r = await main(['--criar', '--submeter', '--confirmado'], LIGADO, [...VALIDOS.slice(0, 2), ruim]);
    expect(r.rc).not.toBe(0);
    expect(espiao).toHaveBeenCalledTimes(0);
    expect(r.lines.join('\n')).toContain(ruim.slug);
    expect(r.lines.join('\n')).toContain('botao_titulo_longo');
  });

  it('o dry-run também reprova (rc≠0) e lista a violação', async () => {
    const r = await main([], {}, [ruim]);
    expect(r.rc).not.toBe(0);
    expect(r.lines.join('\n')).toContain('botao_titulo_longo');
  });
});

describe('validarContent: cada regra da Twilio/Meta', () => {
  const OK = {
    friendlyName: 'regua_x', language: 'pt_BR',
    body: 'Oi {{1}}, tudo bem? Seu horário é {{2}}. Responda aqui se precisar de ajuda com isso.',
    variaveis: ['nome', 'hora'], botoes: [{ id: 'REGUA_SIM', title: 'Sim' }],
  };
  const com = (p: Partial<typeof OK>) => validarContent({ ...OK, ...p });

  it('conteúdo válido não tem violação', () => { expect(com({})).toEqual([]); });
  it('friendly_name só [a-z0-9_]', () => { expect(com({ friendlyName: 'Regua-X' })).toContain('friendly_name_formato'); });
  it('friendly_name ≤ 512', () => { expect(com({ friendlyName: 'a'.repeat(513) })).toContain('friendly_name_longo'); });
  it('language no formato xx ou xx_YY (hífen reprova)', () => {
    expect(com({ language: 'pt-BR' })).toContain('idioma_formato');
    expect(com({ language: 'es_AR' })).toEqual([]);
    expect(com({ language: 'en' })).toEqual([]);
  });
  it('corpo ≤ 1024', () => { expect(com({ body: `Oi {{1}} ${'a '.repeat(600)}fim`, variaveis: ['nome'] })).toContain('corpo_longo'); });
  it('≤ 10 botões', () => {
    const b = Array.from({ length: 11 }, (_, i) => ({ id: `ID${i}`, title: `B${i}` }));
    expect(com({ botoes: b })).toContain('botoes_demais');
  });
  it('título de botão ≤ 20 (20 passa, 21 reprova)', () => {
    expect(com({ botoes: [{ id: 'A', title: 'x'.repeat(20) }] })).toEqual([]);
    expect(com({ botoes: [{ id: 'A', title: 'x'.repeat(21) }] })).toContain('botao_titulo_longo');
  });
  it('id de botão ≤ 200', () => { expect(com({ botoes: [{ id: 'A'.repeat(201), title: 'Sim' }] })).toContain('botao_id_longo'); });
  it('cada {{n}} precisa de valor de exemplo', () => {
    expect(com({ variaveis: ['nome'] })).toContain('variavel_sem_amostra');
    expect(com({ variaveis: ['nome', ' '] })).toContain('variavel_sem_amostra');
  });
  it('SUP-40: variável sem amostra realista no mapa reprova (nunca amostra vazia nem o nome)', () => {
    expect(com({ variaveis: ['nome', 'variavel_inventada'] })).toContain('variavel_sem_amostra_conhecida');
    expect(com({})).not.toContain('variavel_sem_amostra_conhecida');
  });
  it('{{n}} sequenciais a partir de 1', () => {
    expect(com({ body: 'Oi {{2}}, tudo bem com você hoje? Responda aqui por favor, obrigado.', variaveis: ['a', 'b'] })).toContain('variavel_nao_sequencial');
  });
  it('variável no início, no fim (mesmo com pontuação) e adjacentes reprovam', () => {
    expect(com({ body: '{{1}} chegou ao fim da fila e precisa de atenção agora, {{2}} também.' })).toContain('variavel_no_inicio');
    expect(com({ body: 'Seu horário de entrada e de saída combinado é {{1}} e {{2}}.' })).toContain('variavel_no_fim');
    expect(com({ body: 'Oi {{1}}{{2}} tudo bem com você hoje? Responda aqui por favor, obrigado.' })).toContain('variaveis_adjacentes');
  });
  it('2x+1 palavras fora de variável para x variáveis', () => {
    expect(com({ body: 'Oi {{1}}, gate {{2}}. Obrigado.' })).toContain('poucas_palavras_por_variavel');
  });
});

describe('duas fases em --criar --submeter --confirmado', () => {
  it('fase 1 cria os 62 ANTES da 1ª submissão (nenhuma submissão intercalada)', async () => {
    await main(['--criar', '--submeter', '--confirmado'], LIGADO, VALIDOS);
    const seq = chamadas().filter((c) => c.method === 'POST').map((c) => (c.url.includes('/ApprovalRequests/') ? 'S' : 'C')).join('');
    expect(seq).toBe('C'.repeat(WA.length) + 'S'.repeat(WA.length));
  });

  it('falha na criação do 3º → para, imprime os sids já criados e faz 0 submissões', async () => {
    rede({ falhaNaCriacao: 3 });
    const r = await main(['--criar', '--submeter', '--confirmado'], LIGADO, VALIDOS);
    expect(r.rc).not.toBe(0);
    expect(criacoes()).toHaveLength(3);
    expect(submissoes()).toHaveLength(0);
    const out = r.lines.join('\n');
    expect(out).toContain('HX001');
    expect(out).toContain('HX002');
    expect(out).toContain(WA[2].slug); // o slug que falhou aparece no erro
  });

  it('idempotência: friendly_name regua_* que já existe na conta reusa o sid e não cria outro', async () => {
    rede({ existentes: [{ sid: 'HXjaexiste', friendly_name: WA[0].slug }, { sid: 'HXoutro', friendly_name: 'ar_nao_regua' }] });
    const r = await main(['--criar', '--submeter', '--confirmado'], LIGADO, VALIDOS);
    expect(r.rc).toBe(0);
    expect(criacoes()).toHaveLength(WA.length - 1);
    expect(criacoes().map((c) => c.body.friendly_name)).not.toContain(WA[0].slug);
    expect(submissoes().map((c) => c.url)).toContain('https://content.twilio.com/v1/Content/HXjaexiste/ApprovalRequests/whatsapp');
    expect(submissoes()).toHaveLength(WA.length);
  });
});

describe('toContent: variáveis do catálogo viram {{n}} (inclui as com dígito: data_1, hora_1)', () => {
  it.each(WA.map((t) => [t.slug, t] as const))('%s: nenhum {x} sobra e o maior {{n}} == nº de vars', (_slug, t) => {
    const { body } = toContent(t as Parameters<typeof toContent>[0]);
    expect(body).not.toMatch(/(?<!\{)\{[a-z_0-9]+\}(?!\})/);
    const ns = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    expect(Math.max(0, ...ns)).toBe((t as Parameters<typeof toContent>[0]).vars.length);
  });

  it('cobre os 62 slugs WhatsApp', () => { expect(WA).toHaveLength(62); });
});
