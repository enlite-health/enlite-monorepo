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
const SAYS = ['offTopic', 'notUnderstood', 'repeat', 'repeatSame', 'changePrevious', 'changePreviousAlone', 'changeSaved', 'hint', 'limit'];

describe('prescreening.chat — i18n', () => {
  it('es e pt-BR têm as MESMAS folhas em prescreening.chat, todas não vazias', () => {
    expect(Object.keys(chat(es)).length).toBeGreaterThan(20);
    expect(Object.keys(chat(pt)).sort()).toEqual(Object.keys(chat(es)).sort());
    for (const l of [chat(es), chat(pt)]) for (const [k, x] of Object.entries(l)) expect(x.trim().length, k).toBeGreaterThan(0);
  });
  it('cada fala existe em v0 e v1 nos dois idiomas', () => {
    for (const l of [es, pt]) for (const s of SAYS) for (const v of ['v0', 'v1']) expect(l[`chat.say.${s}.${v}`], `${s}.${v}`).toBeTruthy();
  });
  it('os marcadores {{…}} de cada folha são iguais em es e pt-BR', () => {
    for (const [k, x] of Object.entries(chat(es))) expect(marks(chat(pt)[k]), k).toEqual(marks(x));
  });
  it('nenhuma folha de prescreening.chat tem chave ALL_CAPS', () => {
    for (const k of Object.keys(chat(es))) for (const seg of k.split('.')) expect(seg, k).not.toMatch(/^[A-Z][A-Z0-9_]+$/);
  });
});
