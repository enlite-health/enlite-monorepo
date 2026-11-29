/**
 * omSignals.ts (F4A, D842) — peças puras: problema por lista (espelho dos limites do servidor), estado inicial, corpo só com itens selecionados.
 * Rótulos 100% sintéticos ("Señal sintética QA n").
 */
import { describe, it, expect } from 'vitest';
import { OM_SIGNALS_MAX_PER_ITEM, OM_SIGNAL_LABEL_MAX } from '@domain/entities/TherapeuticProject';
import { omItemKey, omSignalsBlocked, omSignalsPayload, omSignalsProblem, omSignalsStateOf, selectedItemKeys } from '../omSignals';

const sinais = (n: number): string[] => Array.from({ length: n }, (_, i) => `Señal sintética QA ${i + 1}`);

describe('omSignalsProblem — espelho dos limites do servidor (a regra é dele)', () => {
  it('lista válida (controle positivo) e lista vazia de linhas não é problema', () => {
    expect(omSignalsProblem(sinais(2))).toBeNull();
    expect(omSignalsProblem([])).toBeNull();
  });
  it('20 passam; o 21º → tooMany', () => {
    expect(omSignalsProblem(sinais(OM_SIGNALS_MAX_PER_ITEM))).toBeNull();
    expect(omSignalsProblem(sinais(OM_SIGNALS_MAX_PER_ITEM + 1))).toBe('tooMany');
  });
  it('vazio ou só espaços → empty; 200 passa e 201 (depois do trim) → tooLong', () => {
    expect(omSignalsProblem(['Señal sintética QA 1', ''])).toBe('empty');
    expect(omSignalsProblem(['   '])).toBe('empty');
    expect(omSignalsProblem(['a'.repeat(OM_SIGNAL_LABEL_MAX)])).toBeNull();
    expect(omSignalsProblem([` ${'a'.repeat(OM_SIGNAL_LABEL_MAX)} `])).toBeNull();
    expect(omSignalsProblem(['a'.repeat(OM_SIGNAL_LABEL_MAX + 1)])).toBe('tooLong');
  });
  it('repetido sem diferenciar caixa nem acento → repeated', () => {
    expect(omSignalsProblem(['Señal sintética', 'SEÑAL SINTÉTICA'])).toBe('repeated');
    expect(omSignalsProblem(['Senal sintetica', 'Señal sintética'])).toBe('repeated');
    expect(omSignalsProblem(['Señal sintética A', 'Señal sintética B'])).toBeNull();
  });
});

describe('estado e corpo', () => {
  const obj = '11111111-1111-4111-8111-111111111111';
  const act = '22222222-2222-4222-8222-222222222222';

  it('estado inicial: da versão de origem; null (redigido) e undefined (não carregada) viram estado vazio, nunca lista', () => {
    expect(omSignalsStateOf([{ itemKind: 'objective', itemId: obj, labels: ['Señal sintética QA 1'] }])).toEqual({ [omItemKey('objective', obj)]: ['Señal sintética QA 1'] });
    expect(omSignalsStateOf(null)).toEqual({});
    expect(omSignalsStateOf(undefined)).toEqual({});
  });

  it('corpo: só itens SELECIONADOS e com lista; sinais com trim; lista vazia não vira item', () => {
    const state = { [omItemKey('objective', obj)]: ['  Señal sintética QA 1 ', 'Señal sintética QA 2'], [omItemKey('activity', act)]: [] };
    const plano = selectedItemKeys([{ specificObjectiveIds: [obj], activityIds: [act] }]);
    expect(omSignalsPayload(state, plano)).toEqual([{ itemKind: 'objective', itemId: obj, labels: ['Señal sintética QA 1', 'Señal sintética QA 2'] }]);
    // item desmarcado do plano não vai ao corpo (o servidor o recusaria como fora do plano)
    expect(omSignalsPayload(state, selectedItemKeys([{ specificObjectiveIds: [], activityIds: [act] }]))).toEqual([]);
  });

  it('bloqueio: problema em item SELECIONADO bloqueia; o mesmo problema em item desmarcado não', () => {
    const state = { [omItemKey('objective', obj)]: ['Señal sintética', 'señal sintetica'] };
    expect(omSignalsBlocked(state, selectedItemKeys([{ specificObjectiveIds: [obj], activityIds: [] }]))).toBe(true);
    expect(omSignalsBlocked(state, selectedItemKeys([{ specificObjectiveIds: [], activityIds: [] }]))).toBe(false);
  });
});
