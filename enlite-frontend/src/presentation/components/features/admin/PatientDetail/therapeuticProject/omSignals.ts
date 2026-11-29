/**
 * Lista de sinais da OM no editor do PTI (D842) — peças puras do front: chave por item, estado do formulário, problema por lista e corpo.
 *
 * A REGRA é do servidor (422 `om_signals_invalid`/`om_signals_item_invalid`); aqui só se ESPELHAM os limites (≤ 20 sinais, 1..200 caracteres,
 * sem repetição por `lower + sem acento`) para a tela bloquear o envio com mensagem antes de ir à rede. O front NUNCA decide "este item é OM":
 * lê `answerKind === 'MULTI_CHOICE'` que a cascata do servidor devolve.
 */
import {
  OM_SIGNALS_MAX_PER_ITEM,
  OM_SIGNAL_LABEL_MAX,
  type OmItemKind,
  type OmSignalsItem,
} from '@domain/entities/TherapeuticProject';

/** `rows` = o que está nos campos de texto de UM item (pode conter linha vazia: o problema aparece, o envio bloqueia). */
export type OmSignalsState = Readonly<Record<string, readonly string[]>>;
export type OmSignalsProblem = 'empty' | 'repeated' | 'tooMany' | 'tooLong';

export const omItemKey = (kind: OmItemKind, id: string): string => `${kind}:${id}`;

const comparable = (label: string): string => label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** O primeiro problema da lista de um item, ou `null`. Uma linha a mais que o limite (21) É representável: a tela mostra o aviso e bloqueia. */
export function omSignalsProblem(rows: readonly string[]): OmSignalsProblem | null {
  if (rows.length > OM_SIGNALS_MAX_PER_ITEM) return 'tooMany';
  const seen = new Set<string>();
  for (const raw of rows) {
    const label = raw.trim();
    if (label.length === 0) return 'empty';
    if (label.length > OM_SIGNAL_LABEL_MAX) return 'tooLong';
    const key = comparable(label);
    if (seen.has(key)) return 'repeated';
    seen.add(key);
  }
  return null;
}

/** Estado inicial a partir da versão de origem (`null` = redigido e `undefined` = não carregada: ambos sem linha nenhuma). */
export const omSignalsStateOf = (items: readonly OmSignalsItem[] | null | undefined): OmSignalsState =>
  Object.fromEntries((items ?? []).map((i) => [omItemKey(i.itemKind, i.itemId), [...i.labels]]));

/** Há problema em algum item SELECIONADO no plano? (item desmarcado não conta: o corpo nem o leva). */
export const omSignalsBlocked = (state: OmSignalsState, selected: ReadonlySet<string>): boolean =>
  Object.entries(state).some(([key, rows]) => selected.has(key) && omSignalsProblem(rows) !== null);

/** Corpo: só itens selecionados no plano e com lista; sinais com `trim`. Lista vazia não vira item (item ausente = sem lista, DC-19). */
export function omSignalsPayload(state: OmSignalsState, selected: ReadonlySet<string>): OmSignalsItem[] {
  return Object.entries(state)
    .filter(([key, rows]) => selected.has(key) && rows.length > 0)
    .map(([key, rows]) => {
      // o id pode conter ':' (ids de teste): separa só no PRIMEIRO
      const cut = key.indexOf(':');
      return { itemKind: key.slice(0, cut) as OmItemKind, itemId: key.slice(cut + 1), labels: rows.map((r) => r.trim()) };
    });
}

/** Chaves dos itens do plano que vai no corpo (`diagnosisPlans`): objetivos e atividades marcados. */
export function selectedItemKeys(plans: ReadonlyArray<{ specificObjectiveIds: readonly string[]; activityIds: readonly string[] }>): Set<string> {
  return new Set(plans.flatMap((p) => [...p.specificObjectiveIds.map((id) => omItemKey('objective', id)), ...p.activityIds.map((id) => omItemKey('activity', id))]));
}

/** Alça que o formulário entrega aos blocos: linhas atuais de um item e a troca delas. Ausente = o campo não existe (sem `patient_clinical:read`). */
export interface OmSignalsHandle {
  rowsOf(itemKind: OmItemKind, itemId: string): readonly string[];
  onChange(itemKind: OmItemKind, itemId: string, rows: readonly string[]): void;
}
