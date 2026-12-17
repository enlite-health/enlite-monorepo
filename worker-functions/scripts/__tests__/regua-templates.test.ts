/**
 * Script de templates da régua (SUP-13): dry-run sem rede; criar/submeter só com --confirmado + flag.
 * Zero rede real: `global.fetch` é espião.
 */
import { main, toContent } from '../regua-templates';
import { TEMPLATES } from '../../src/modules/regua/infrastructure/templates/reguaTemplateCatalog';

const WA = TEMPLATES.filter((t) => t.medium === 'WHATSAPP');
const LIGADO = { TWILIO_ACCOUNT_SID: 'ACfake', TWILIO_AUTH_TOKEN: 'tokenfake', TEMPLATE_SUBMISSION_ENABLED: 'true' };

let espiao: jest.Mock;
beforeEach(() => {
  espiao = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ sid: 'HXfake' }), text: async () => '' });
  global.fetch = espiao as unknown as typeof fetch;
});
afterEach(() => { jest.restoreAllMocks(); });

describe('regua-templates --dry-run (padrão)', () => {
  it('imprime 1 linha JSON por slug WhatsApp e faz 0 chamadas de rede', async () => {
    const r = await main([], {});
    expect(WA.length).toBeGreaterThan(0);
    expect(r.rc).toBe(0);
    expect(r.lines).toHaveLength(WA.length);
    expect(espiao).toHaveBeenCalledTimes(0);
    const l = JSON.parse(r.lines[0]);
    expect(Object.keys(l).sort()).toEqual(['buttons', 'language', 'slug', 'type', 'variables']);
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
});

describe('regua-templates --criar / --submeter', () => {
  it('--criar sem --confirmado sai rc≠0 e 0 chamadas', async () => {
    const r = await main(['--criar'], LIGADO);
    expect(r.rc).not.toBe(0);
    expect(espiao).toHaveBeenCalledTimes(0);
  });

  it('--submeter sem --confirmado sai rc≠0 e 0 chamadas', async () => {
    const r = await main(['--submeter'], LIGADO);
    expect(r.rc).not.toBe(0);
    expect(espiao).toHaveBeenCalledTimes(0);
  });

  it('--confirmado sem a flag TEMPLATE_SUBMISSION_ENABLED sai rc≠0 e 0 chamadas', async () => {
    const r = await main(['--criar', '--confirmado'], { ...LIGADO, TEMPLATE_SUBMISSION_ENABLED: undefined });
    expect(r.rc).not.toBe(0);
    expect(espiao).toHaveBeenCalledTimes(0);
  });

  it('--criar --confirmado envia 1 Content por slug, com quick-reply e ids DF-11 nos passos com botão', async () => {
    const r = await main(['--criar', '--confirmado'], LIGADO);
    expect(r.rc).toBe(0);
    expect(espiao).toHaveBeenCalledTimes(WA.length);
    const bodies = espiao.mock.calls.map(([, init]) => JSON.parse(init.body));
    const esperadoComBotao = WA.filter((t) => t.medium === 'WHATSAPP' && t.buttons.length > 0);
    const qr = bodies.filter((b) => b.types['twilio/quick-reply']);
    expect(qr).toHaveLength(esperadoComBotao.length);
    qr.forEach((b) => b.types['twilio/quick-reply'].actions.forEach((a: { id: string }) => expect(a.id).toMatch(/^REGUA_/)));
    // {nome} do catálogo virou {{n}} do Twilio
    bodies.forEach((b) => expect(JSON.stringify(b.types)).not.toMatch(/\{[a-z_]+\}/));
    espiao.mock.calls.forEach(([url]) => expect(String(url)).toContain('/v1/Content'));
  });

  it('--criar --submeter --confirmado cria e depois submete (2 chamadas por slug)', async () => {
    const r = await main(['--criar', '--submeter', '--confirmado'], LIGADO);
    expect(r.rc).toBe(0);
    expect(espiao).toHaveBeenCalledTimes(WA.length * 2);
    expect(String(espiao.mock.calls[1][0])).toContain('/ApprovalRequests/whatsapp');
  });
});

describe('toContent: variáveis do catálogo viram {{n}} (inclui as com dígito: data_1, hora_1)', () => {
  it.each(WA.map((t) => [t.slug, t] as const))('%s: nenhum {x} sobra e o maior {{n}} == nº de vars', (_slug, t) => {
    const { body } = toContent(t as Parameters<typeof toContent>[0]);
    expect(body).not.toMatch(/(?<!\{)\{[a-z_0-9]+\}(?!\})/);
    const ns = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    expect(Math.max(0, ...ns)).toBe((t as Parameters<typeof toContent>[0]).vars.length);
  });

  it('cobre os 58 slugs WhatsApp', () => { expect(WA).toHaveLength(58); });
});
