import { OmSignals, OmSignalsInvalidError, OM_SIGNALS_MAX_PER_ITEM, OM_SIGNAL_LABEL_MAX, omSignalKey, type OmSignalsItemInput } from '../TherapeuticOmSignals';
import { ByDiagnosisLayout, type TherapeuticProjectVersion } from '../TherapeuticProject';

const OBJ = '11111111-1111-4111-8111-111111111111';
const ACT = '22222222-2222-4222-8222-222222222222';
// rótulos 100% sintéticos (nunca texto clínico real)
const item = (labels: string[], over: Partial<OmSignalsItemInput> = {}): OmSignalsItemInput => ({ itemKind: 'objective', itemId: OBJ, labels, ...over });
const razao = (inputs: OmSignalsItemInput[]): string | null => {
  try {
    OmSignals.of(inputs);
    return null;
  } catch (e) {
    return e instanceof OmSignalsInvalidError ? e.reason : `outro:${String(e)}`;
  }
};
const labels = (n: number): string[] => Array.from({ length: n }, (_, i) => `Señal sintética QA ${i + 1}`);

describe('OmSignals — limites e regras puras (DC-19)', () => {
  it('controle positivo: 2 sinais válidos entram com trim, na ordem escrita', () => {
    const s = OmSignals.of([item(['  Señal sintética QA 1 ', 'Señal sintética QA 2'])]);
    expect(s.items).toEqual([{ itemKind: 'objective', itemId: OBJ, labels: ['Señal sintética QA 1', 'Señal sintética QA 2'] }]);
    expect(s.labelCount()).toBe(2);
  });

  it('20 sinais passam; o 21º → too_many', () => {
    expect(razao([item(labels(OM_SIGNALS_MAX_PER_ITEM))])).toBeNull();
    expect(razao([item(labels(OM_SIGNALS_MAX_PER_ITEM + 1))])).toBe('too_many');
  });

  it('sinal de 200 caracteres passa; de 201 → label_too_long (contado DEPOIS do trim)', () => {
    expect(razao([item(['a'.repeat(OM_SIGNAL_LABEL_MAX)])])).toBeNull();
    expect(razao([item([`  ${'a'.repeat(OM_SIGNAL_LABEL_MAX)}  `])])).toBeNull();
    expect(razao([item(['a'.repeat(OM_SIGNAL_LABEL_MAX + 1)])])).toBe('label_too_long');
  });

  it('sinal vazio ou só espaços → label_empty', () => {
    expect(razao([item([''])])).toBe('label_empty');
    expect(razao([item(['Señal sintética QA 1', '   '])])).toBe('label_empty');
  });

  it('repetido sem diferenciar caixa nem acento → label_repeated; diferente passa (controle positivo)', () => {
    expect(razao([item(['Señal sintética QA', 'SEÑAL SINTÉTICA QA'])])).toBe('label_repeated');
    expect(razao([item(['Senal sintetica QA', 'Señal sintética QA'])])).toBe('label_repeated');
    expect(razao([item(['Señal sintética QA 1', 'Señal sintética QA 2'])])).toBeNull();
    expect(omSignalKey('ÁÉÍÓÚ Ñ')).toBe('aeiou n');
  });

  it('a repetição vale POR ITEM: o mesmo texto em objetivo e atividade diferentes passa', () => {
    expect(razao([item(['Señal sintética QA 1']), item(['Señal sintética QA 1'], { itemKind: 'activity', itemId: ACT })])).toBeNull();
  });

  it('o mesmo item duas vezes no corpo → item_repeated (apontando o índice)', () => {
    let erro: unknown;
    try { OmSignals.of([item(['Señal sintética QA 1']), item(['Señal sintética QA 2'])]); } catch (e) { erro = e; }
    expect(erro).toMatchObject({ code: 'om_signals_invalid', reason: 'item_repeated', itemIndex: 1 });
  });

  it('`labels: []` = item sem lista: entra no conjunto mas não vira linha; `of([])` = conjunto vazio, distinto de campo ausente', () => {
    const s = OmSignals.of([item([]), item(['Señal sintética QA 1'], { itemKind: 'activity', itemId: ACT })]);
    expect(s.items).toHaveLength(2);
    expect(s.withLists().map((i) => i.itemId)).toEqual([ACT]);
    expect(OmSignals.of([]).items).toEqual([]);
  });

  it('o erro nunca carrega o rótulo (mensagem, campos e JSON)', () => {
    let erro: Error | undefined;
    try { OmSignals.of([item(['SINAL-ESPIA-4A', 'sinal-espia-4a'])]); } catch (e) { erro = e as Error; }
    expect(erro).toBeInstanceOf(OmSignalsInvalidError);
    expect(`${erro!.message} ${JSON.stringify(erro)}`).not.toMatch(/ESPIA/i);
  });
});

describe('omSignals é MICRO: não entra na comparação MACRO da edição (D328)', () => {
  it('ByDiagnosisLayout.macroChanged ignora omSignals', () => {
    const origin = {
      contractedServiceId: 'svc', diagnoses: [{ uri: 'u1', title: 't' }], clinicalContext: 'c', generalObjective: 'g', diagnosisPlans: [],
    } as unknown as TherapeuticProjectVersion;
    const candidate = { contractedServiceId: 'svc', diagnoses: [{ uri: 'u1' }], clinicalContext: 'c', generalObjective: 'g', diagnosisPlans: [] };
    const layout = new ByDiagnosisLayout();
    const semLista = layout.macroChanged(origin, candidate);
    expect(layout.macroChanged(origin, { ...candidate, omSignals: [item(['Señal sintética QA 1'])] })).toEqual(semLista);
    // controle positivo: o medidor enxerga mudança MACRO de verdade
    expect(layout.macroChanged(origin, { ...candidate, clinicalContext: 'outro' })).toContain('clinicalContext');
  });
});
