/**
 * T029 — i18n da pré-triagem: `prescreening` tem as MESMAS chaves em es e pt-BR (não vazias) e toda chave literal usada
 * pelos arquivos Prescreening*.tsx existe nos dois. Lê por readdirSync, então a T047 não precisa editar este teste.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import esJson from '../locales/es.json';
import ptBRJson from '../locales/pt-BR.json';

type Tree = { [k: string]: string | Tree };
const leaves = (t: Tree, prefix = ''): string[] =>
  Object.entries(t).flatMap(([k, v]) => (typeof v === 'string' ? [`${prefix}${k}`] : leaves(v, `${prefix}${k}.`)));
const get = (t: Tree, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], t);

const es = esJson as unknown as Tree;
const pt = ptBRJson as unknown as Tree;
const PAGES = join(__dirname, '../../../presentation/pages/public');
const files = [PAGES, join(PAGES, 'components')].flatMap((d) =>
  readdirSync(d).filter((f) => /^Prescreening.*\.tsx$/.test(f) && !f.includes('.test.')).map((f) => join(d, f)),
);
const source = files.map((f) => readFileSync(f, 'utf8')).join('\n');

describe('prescreening — i18n', () => {
  it('es e pt-BR têm exatamente as mesmas chaves em prescreening, todas não vazias', () => {
    expect(leaves(pt.prescreening as Tree).sort()).toEqual(leaves(es.prescreening as Tree).sort());
    for (const k of leaves(es.prescreening as Tree)) {
      expect(String(get(es.prescreening as Tree, k)).trim().length, `es ${k}`).toBeGreaterThan(0);
      expect(String(get(pt.prescreening as Tree, k)).trim().length, `pt ${k}`).toBeGreaterThan(0);
    }
  });

  it("toda chave t('prescreening.…') literal das páginas Prescreening* existe nos dois idiomas", () => {
    const usadas = [...source.matchAll(/t\(\s*'(prescreening\.[\w.]+)'/g)].map((m) => m[1]);
    expect(usadas.length).toBeGreaterThanOrEqual(15);
    for (const k of usadas) {
      expect(typeof get(es, k), `es ${k}`).toBe('string');
      expect(typeof get(pt, k), `pt ${k}`).toBe('string');
    }
  });
});
