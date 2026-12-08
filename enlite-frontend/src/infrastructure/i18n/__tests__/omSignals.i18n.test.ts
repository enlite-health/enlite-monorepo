/**
 * F4A (D842) — chaves `therapeuticProjectForm.omSignals*` existem em es e pt-BR, com o texto exato e a mesma interpolação.
 */
import { describe, it, expect } from 'vitest';
import esJson from '../locales/es.json';
import ptBRJson from '../locales/pt-BR.json';

const get = (json: unknown, path: string): unknown => path.split('.').reduce((o, k) => (o as Record<string, unknown> | undefined)?.[k], json);

const OM: Record<string, { es: string; ptBR: string }> = {
  title: { es: 'Lista de señales', ptBR: 'Lista de sinais' },
  help: {
    es: 'Escribí señales de conducta observables; no incluyas nombres ni datos de identificación.',
    ptBR: 'Escreva sinais de conduta observáveis; não inclua nomes nem dados de identificação.',
  },
  rowLabel: { es: 'Señal {{n}}', ptBR: 'Sinal {{n}}' },
  add: { es: 'Agregar señal', ptBR: 'Adicionar sinal' },
  remove: { es: 'Quitar señal {{n}}', ptBR: 'Remover sinal {{n}}' },
  none: { es: 'Sin señales cargadas.', ptBR: 'Nenhum sinal cadastrado.' },
  readTitle: { es: 'Lista de señales', ptBR: 'Lista de sinais' },
  errorEmpty: { es: 'Hay una señal vacía. Escribila o quitala.', ptBR: 'Há um sinal vazio. Escreva-o ou remova-o.' },
  errorRepeated: { es: 'Hay una señal repetida. Cada señal debe ser distinta.', ptBR: 'Há um sinal repetido. Cada sinal deve ser diferente.' },
  errorTooMany: { es: 'Máximo 20 señales por ítem.', ptBR: 'Máximo de 20 sinais por item.' },
  errorTooLong: { es: 'Una señal supera los 200 caracteres.', ptBR: 'Um sinal passa de 200 caracteres.' },
  refusedInvalid: {
    es: 'La lista de señales no es válida: revisá que no haya señales vacías ni repetidas y que no pasen de 20.',
    ptBR: 'A lista de sinais não é válida: confira que não haja sinais vazios nem repetidos e que não passem de 20.',
  },
  refusedItem: {
    es: 'La lista de señales apunta a un ítem que ya no es de opción múltiple en este plan. Revisá los objetivos y actividades.',
    ptBR: 'A lista de sinais aponta para um item que já não é de múltipla escolha neste plano. Revise os objetivos e atividades.',
  },
};

describe('lista de sinais da OM (D842) — therapeuticProjectForm.omSignals* em es + pt-BR', () => {
  it.each(Object.keys(OM))('omSignals.%s: texto exato nos 2 idiomas', (key) => {
    const path = `therapeuticProjectForm.omSignals${key[0].toUpperCase()}${key.slice(1)}`;
    expect(get(esJson, path)).toBe(OM[key].es);
    expect(get(ptBRJson, path)).toBe(OM[key].ptBR);
  });

  it('paridade: as mesmas chaves nos dois idiomas e a mesma interpolação', () => {
    const pick = (json: unknown): Record<string, string> =>
      Object.fromEntries(Object.entries(get(json, 'therapeuticProjectForm') as Record<string, string>).filter(([k]) => k.startsWith('omSignals')));
    const es = pick(esJson);
    const pt = pick(ptBRJson);
    expect(Object.keys(es)).toHaveLength(Object.keys(OM).length);
    expect(Object.keys(pt).sort()).toEqual(Object.keys(es).sort());
    for (const key of Object.keys(es)) {
      const vars = (v: string): string[] => [...v.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();
      expect(vars(pt[key]), key).toEqual(vars(es[key]));
    }
  });
});
