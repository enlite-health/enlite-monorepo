/**
 * Lista de sinais da escala OM por item do PTI (change reporte-diario-pendente-om-cifra, F4A, D842, DC-19).
 *
 * O CTM escreve, no editor do PTI, os sinais de conduta que o prestador marca no informe quando o objetivo/atividade
 * é da escala OM (MULTI_CHOICE). Cada sinal é TEXTO CLÍNICO: este módulo nunca ecoa um rótulo em erro nem em log
 * (os erros trazem só o código da regra, o tipo e o id do item e o índice).
 *
 * Semântica do fio (DC-19), um significado por forma:
 *   · campo AUSENTE      = herdar da versão de origem (só `edit`; em `new` = nenhuma lista) — decidido pelo chamador;
 *   · campo PRESENTE     = EXATAMENTE esse conjunto: item que não aparece = sem lista; `labels: []` = sem lista;
 *   · `OmSignals.of([])` = "apurei, sem nenhuma lista" (diferente de campo ausente).
 * A regra "o item é OM" e "o item está no plano" depende de banco: é do repositório (`om_signals_item_invalid`).
 * Aqui mora só o que é PURO: limites, trim, repetição e item repetido.
 */

export const OM_SIGNALS_MAX_PER_ITEM = 20;
export const OM_SIGNAL_LABEL_MAX = 200;

export type OmItemKind = 'objective' | 'activity';
export const OM_ITEM_KINDS: readonly OmItemKind[] = ['objective', 'activity'];

export interface OmSignalsItemInput {
  readonly itemKind: OmItemKind;
  readonly itemId: string;
  readonly labels: readonly string[];
}

export interface OmSignalsItem {
  readonly itemKind: OmItemKind;
  readonly itemId: string;
  /** Já com `trim`, na ordem escrita (a posição gravada é o índice + 1). */
  readonly labels: readonly string[];
}

/** Lista de um item como a LEITURA a devolve (rótulos já decifrados, na ordem da posição). Só itens com lista existem aqui. */
export interface OmSignalsView {
  readonly itemKind: OmItemKind;
  readonly itemId: string;
  readonly labels: readonly string[];
}

export type OmSignalsInvalidReason = 'too_many' | 'label_empty' | 'label_too_long' | 'label_repeated' | 'item_repeated';

/** 422 `om_signals_invalid` — limite, sinal vazio ou repetido. Sem eco de rótulo: só a regra e a posição do item no corpo. */
export class OmSignalsInvalidError extends Error {
  readonly code = 'om_signals_invalid';
  constructor(readonly reason: OmSignalsInvalidReason, readonly itemIndex: number) {
    super('om_signals_invalid');
  }
}

/** 422 `om_signals_item_invalid` — item fora do plano gravado ou que não é da escala OM (conferido no repositório). Só id e tipo. */
export class OmSignalsItemInvalidError extends Error {
  readonly code = 'om_signals_item_invalid';
  constructor(readonly itemKind: OmItemKind, readonly itemId: string) {
    super('om_signals_item_invalid');
  }
}

/** Chave de comparação da repetição: sem diferenciar caixa nem acento. */
export const omSignalKey = (label: string): string => label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const itemKeyOf = (i: OmSignalsItemInput): string => `${i.itemKind}:${i.itemId}`;

function checkLabels(labels: readonly string[], itemIndex: number): string[] {
  if (labels.length > OM_SIGNALS_MAX_PER_ITEM) throw new OmSignalsInvalidError('too_many', itemIndex);
  const trimmed = labels.map((l) => l.trim());
  const seen = new Set<string>();
  for (const label of trimmed) {
    if (label.length === 0) throw new OmSignalsInvalidError('label_empty', itemIndex);
    if (label.length > OM_SIGNAL_LABEL_MAX) throw new OmSignalsInvalidError('label_too_long', itemIndex);
    const key = omSignalKey(label);
    if (seen.has(key)) throw new OmSignalsInvalidError('label_repeated', itemIndex);
    seen.add(key);
  }
  return trimmed;
}

/** Conjunto validado de listas por item (value object imutável). */
export class OmSignals {
  private constructor(readonly items: readonly OmSignalsItem[]) {}

  /** Valida o corpo `omSignals`; lança `OmSignalsInvalidError` (sem rótulo na mensagem). */
  static of(inputs: readonly OmSignalsItemInput[]): OmSignals {
    const seenItems = new Set<string>();
    const items = inputs.map((input, index): OmSignalsItem => {
      const key = itemKeyOf(input);
      if (seenItems.has(key)) throw new OmSignalsInvalidError('item_repeated', index);
      seenItems.add(key);
      return Object.freeze({ itemKind: input.itemKind, itemId: input.itemId, labels: Object.freeze(checkLabels(input.labels, index)) });
    });
    return new OmSignals(Object.freeze(items));
  }

  /** Itens que de fato têm lista (`labels: []` = sem lista, não vira linha). */
  withLists(): readonly OmSignalsItem[] {
    return this.items.filter((i) => i.labels.length > 0);
  }

  /** Total de rótulos a cifrar (um `encrypt` por rótulo). */
  labelCount(): number {
    return this.items.reduce((n, i) => n + i.labels.length, 0);
  }
}
