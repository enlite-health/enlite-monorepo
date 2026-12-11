import { describe, it, expect } from 'vitest';
import esJson from '../locales/es.json';
import ptBRJson from '../locales/pt-BR.json';

type Tree = { [k: string]: string | Tree };
const leaves = (t: Tree, p = ''): Record<string, string> =>
  Object.entries(t).reduce<Record<string, string>>(
    (a, [k, v]) => ({ ...a, ...(typeof v === 'string' ? { [`${p}${k}`]: v } : leaves(v, `${p}${k}.`)) }), {});
const es = leaves((esJson as unknown as Tree).prescreening as Tree);
const pt = leaves((ptBRJson as unknown as Tree).prescreening as Tree);
const chat = (l: Record<string, string>) => Object.fromEntries(Object.entries(l).filter(([k]) => k.startsWith('chat.')));
const marks = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort();
const SAFE = ['offTopic', 'hint', 'changePrevious'];
const FOLLOW = ['offTopic', 'hint', 'notUnderstood', 'repeat'];
// Phone numbers of the crisis text, per country; the text itself waits for Marcel and legal (spec 114, DF-53).
const PHONES = { es: ['911', '144', '135', '5275-1135'], pt: ['190', '188', '180'] };

describe('prescreening.chat — i18n', () => {
  it('es e pt-BR têm as MESMAS folhas em prescreening.chat, todas não vazias', () => {
    expect(Object.keys(chat(es)).length).toBeGreaterThan(20);
    expect(Object.keys(chat(pt)).sort()).toEqual(Object.keys(chat(es)).sort());
    for (const l of [chat(es), chat(pt)]) for (const [k, x] of Object.entries(l)) expect(x.trim().length, k).toBeGreaterThan(0);
  });
  it('a ponte depois de troca gravada existe em v0 e v1 nos dois idiomas', () => {
    for (const l of [es, pt]) for (const v of ['v0', 'v1']) expect(l[`chat.say.changeSaved.${v}`], v).toBeTruthy();
  });
  it('frases seguras e conectores existem nos dois idiomas; o conector leva {{q}}; nenhuma fala de desvio antiga sobrou', () => {
    for (const l of [es, pt]) {
      for (const k of SAFE) expect(l[`chat.say.safe.${k}`], `safe.${k}`).toBeTruthy();
      for (const k of FOLLOW) expect(l[`chat.say.follow.${k}`], `follow.${k}`).toContain('{{q}}');
      expect(Object.keys(chat(l)).filter((k) => /^chat\.say\.(offTopic|notUnderstood|repeat|repeatSame|changePrevious|changePreviousAlone|hint|limit)\./.test(k))).toEqual([]);
      expect(Object.keys(chat(l)).filter((k) => /limit/i.test(k))).toEqual([]);
    }
  });
  it('o acolhimento de crise traz os telefones do país em cada idioma e não cobra a pergunta', () => {
    for (const n of PHONES.es) expect(es['chat.crisis'], n).toContain(n);
    for (const n of PHONES.pt) expect(pt['chat.crisis'], n).toContain(n);
    for (const l of [es, pt]) expect(l['chat.crisis']).not.toMatch(/\{\{/);
  });
  it('os marcadores {{…}} de cada folha são iguais em es e pt-BR', () => {
    for (const [k, x] of Object.entries(chat(es))) expect(marks(chat(pt)[k]), k).toEqual(marks(x));
  });
  it('nenhuma folha de prescreening.chat tem chave ALL_CAPS', () => {
    for (const k of Object.keys(chat(es))) for (const seg of k.split('.')) expect(seg, k).not.toMatch(/^[A-Z][A-Z0-9_]+$/);
  });
});
