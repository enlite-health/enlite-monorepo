/**
 * Informe da guarda (spec 092, F2) — o domínio: escalas, resposta (`ScaleAnswer`, sealed), prazo (`ReportDue`, DC-2), molde
 * (`DailyReportTemplate`, DC-4/DC-8) e a validação do envio contra o molde (contrato HTTP do design).
 *
 * Regras que moram SÓ aqui (um dono):
 *   DC-2  prazo = fim da guarda + 24 h; o servidor ainda aceita até +7 dias; o atraso é DERIVADO (nunca gravado).
 *   DC-4  sem PTI vigente → molde vazio (só relatório); objetivo sem pergunta (legado) NÃO é perguntado; atividade sem escala vira `SN`.
 *   L3    escala `MULTI_CHOICE` (OM) só entra no molde quando o item tem a lista de sinais do PTI (DC-9): sem opção, o item NÃO é perguntado.
 *   OM    uma resposta-pai (`NINGUNA` | `LISTA`) + as `pickIds` escolhidas na lista do item; as regras moram em `MULTI_OPTION_RULES`.
 *   DC-8  objetivos obrigatórios, atividades opcionais (linha ausente = "não registrada").
 *   DC-6  a nota NÃO é copiada: o catálogo a devolve por opção; a resposta guarda só (escala, opção).
 *
 * Privacidade: NENHUM erro deste arquivo carrega `narrative` nem resposta — só código da regra. Menos IFs: as regras por tipo de resposta
 * moram numa tabela (`ANSWER_RULES`), não numa cadeia de `if`.
 */

// ── Catálogo de escalas (o que o app e a validação leem) ───────────────────────────────────────────────────────────────

export type AnswerKind = 'SINGLE_CHOICE' | 'COUNT' | 'MULTI_CHOICE';

export interface ScaleOption {
  code: string;
  position: number;
  label: string;
  meaning: string;
  /** `null` = a planilha não define nota para a opção (lacuna L1) — nunca inventada. */
  score: number | null;
  alert: { kind: string; text: string } | null;
  asksReason: boolean;
}

export interface ScaleReason {
  code: string;
  position: number;
  label: string;
}

export interface Scale {
  code: string;
  name: string;
  answeredBy: 'AT' | 'CAREGIVER';
  answerKind: AnswerKind;
  options: ScaleOption[];
  reasons: ScaleReason[];
}

export type ScaleCatalog = ReadonlyMap<string, Scale>;

/** Escala do checklist de atividade sem escala no catálogo (DC-4): Sí/No — binário, não é escala clínica. */
export const FALLBACK_ACTIVITY_SCALE = 'SN';

// ── Resposta (sealed) ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Opções-pai da escala OM (multi): "nenhum sinal" ou "algum da lista do PTI". Reservadas: nenhuma escala de botões as usa. */
export const OM_OPTION_CODES = ['NINGUNA', 'LISTA'] as const;
export type OmOptionCode = (typeof OM_OPTION_CODES)[number];
/** Teto de sinais marcados numa resposta (a lista do PTI tem no máximo 20, DC-19). */
export const MAX_OM_PICKS = 20;

export type ScaleAnswer =
  | { readonly kind: 'choice'; readonly optionCode: string; readonly reasonCode: string | null }
  | { readonly kind: 'count'; readonly value: number }
  | { readonly kind: 'multi'; readonly optionCode: OmOptionCode; readonly pickIds: readonly string[] };

export interface ReportAnswer {
  readonly itemKind: 'objective' | 'activity';
  readonly itemId: string;
  readonly scaleCode: string;
  readonly answer: ScaleAnswer;
}

// ── Erros nomeados (422 do contrato; o corpo NUNCA ecoa narrativa/respostas) ───────────────────────────────────────────

export const DAILY_REPORT_ERROR_CODES = [
  'occurrence_unknown',
  'daily_report_window_closed',
  'pti_version_mismatch',
  'item_not_in_pti',
  'scale_mismatch',
  'option_unknown',
  'reason_required',
  'reason_not_allowed',
  'objective_answer_missing',
  'om_selection_invalid',
  'om_option_unknown',
] as const;
export type DailyReportErrorCode = (typeof DAILY_REPORT_ERROR_CODES)[number];

export class DailyReportError extends Error {
  constructor(readonly code: DailyReportErrorCode) {
    super(code); // a mensagem é o código: nada de texto clínico, nem por engano
    this.name = 'DailyReportError';
  }
}

/**
 * 409 do contrato: `daily_report_conflict` (mesmo id, corpo diferente) e `daily_report_exists` (outro id para a guarda); emenda 077:
 * `daily_report_presence_open` (guarda sem saída aceita/declarada) e `daily_report_template_outdated` (molde ≠ PTI vigente) — os dois retentáveis.
 */
export type DailyReportConflictCode = 'daily_report_conflict' | 'daily_report_exists' | 'daily_report_presence_open' | 'daily_report_template_outdated';

export class DailyReportConflictError extends Error {
  constructor(readonly code: DailyReportConflictCode) {
    super(code);
    this.name = 'DailyReportConflictError';
  }
}

// ── Prazo (DC-2) ───────────────────────────────────────────────────────────────────────────────────────────────────────

const HOUR_MS = 3_600_000;
export const DUE_AFTER_GUARD_HOURS = 24;
export const ACCEPT_AFTER_DUE_DAYS = 7;

export class ReportDue {
  private constructor(readonly dueAt: Date) {}

  /** `guardEndsAt` = fim programado da guarda (instante). */
  static of(guardEndsAt: Date): ReportDue {
    return new ReportDue(new Date(guardEndsAt.getTime() + DUE_AFTER_GUARD_HOURS * HOUR_MS));
  }

  /** Último instante em que o servidor ainda aceita o informe (prazo + 7 dias). */
  get acceptUntil(): Date {
    return new Date(this.dueAt.getTime() + ACCEPT_AFTER_DUE_DAYS * 24 * HOUR_MS);
  }

  /** Fora da janela de aceite → 422 `daily_report_window_closed`. */
  isWindowClosed(now: Date): boolean {
    return now.getTime() > this.acceptUntil.getTime();
  }

  /** Atraso DERIVADO: enviado depois do prazo. Nunca é coluna. */
  isLate(deviceSubmittedAt: Date): boolean {
    return deviceSubmittedAt.getTime() > this.dueAt.getTime();
  }
}

// ── Situação do informe (DC-2): pendente = saída + 4 h sem informe, até o fim da janela de aceite ────────────────────────

/** Horas depois da SAÍDA (fechamento da presença) em que o informe não enviado vira pendente (D840). Constante de domínio, sem env. */
export const PENDING_AFTER_CLOSE_HOURS = 4;

export type ReportStatus = 'SUBMITTED' | 'NOT_CLOSED' | 'EXPIRED' | 'PENDING' | 'WITHIN_GRACE';

export interface ReportStatusInput {
  /** Instante da saída (presença fechada); `null` = guarda ainda não fechada. NUNCA o fim da guarda no lugar dele. */
  closedAt: Date | null;
  /** Fim programado da guarda (instante): só dá a janela de aceite (`ReportDue`). */
  guardEndsAt: Date;
  now: Date;
  submitted: boolean;
}

/** Tabela ORDENADA: a 1ª regra que casa decide. Fronteiras: saída + 4 h exata ⇒ PENDING; exatamente `acceptUntil` ⇒ ainda PENDING (`isWindowClosed` usa `>`). */
const REPORT_STATUS_RULES: ReadonlyArray<readonly [ReportStatus, (i: ReportStatusInput) => boolean]> = [
  ['SUBMITTED', (i) => i.submitted],
  ['NOT_CLOSED', (i) => i.closedAt === null],
  ['EXPIRED', (i) => ReportDue.of(i.guardEndsAt).isWindowClosed(i.now)],
  ['PENDING', (i) => i.now.getTime() >= (i.closedAt as Date).getTime() + PENDING_AFTER_CLOSE_HOURS * HOUR_MS],
  ['WITHIN_GRACE', () => true],
];

/** Pura: recebe `now`, não lê relógio nem grava estado. Derivado, sem coluna (D514/D516). */
export function reportStatusOf(input: ReportStatusInput): ReportStatus {
  const rule = REPORT_STATUS_RULES.find(([, matches]) => matches(input));
  return (rule as readonly [ReportStatus, unknown])[0];
}

// ── Molde (DC-4, DC-8, L3) ─────────────────────────────────────────────────────────────────────────────────────────────

export interface ObjectiveRow {
  id: string;
  title: string;
  question: string | null;
  scaleCode: string | null;
}

export interface ActivityRow {
  id: string;
  title: string;
  description: string | null;
  scaleCode: string | null;
  frequency: string | null;
}

/** Sinal da lista da OM do item (rótulo já decifrado pelo leitor; nunca logado). */
export interface OmOption {
  id: string;
  position: number;
  label: string;
}

/** Listas de sinais por item do molde, chave `omItemKey(kind, id)`. Item ausente (ou lista vazia) = item OM não perguntado. */
export type OmOptionsByItem = ReadonlyMap<string, readonly OmOption[]>;
export const omItemKey = (kind: 'objective' | 'activity', id: string): string => `${kind}:${id}`;
const NO_OM_OPTIONS: OmOptionsByItem = new Map();

export interface TemplateObjective {
  id: string;
  title: string;
  question: string;
  scaleCode: string;
  /** Só em item de escala `MULTI_CHOICE`: a lista de sinais, sempre não vazia, ordenada por `position`. */
  options?: readonly OmOption[];
}

export interface TemplateActivity {
  id: string;
  title: string;
  description: string | null;
  scaleCode: string;
  frequency: string | null;
  options?: readonly OmOption[];
}

/** Activity of the project that the report does not ask (OM without its list of signs): the patient plan shows it, the report ignores it (spec 133 B4). */
export type UnaskedActivity = Pick<TemplateActivity, 'id' | 'title' | 'frequency'>;

/** O que cada tipo de escala exige para ser perguntado: botões e contagem sempre; `MULTI_CHOICE` (OM) só com a lista de sinais do item (DC-9). */
const ASKABLE_KIND: Readonly<Record<AnswerKind, (itemHasOptions: boolean) => boolean>> = {
  SINGLE_CHOICE: () => true,
  COUNT: () => true,
  MULTI_CHOICE: (itemHasOptions) => itemHasOptions,
};

export class DailyReportTemplate {
  private constructor(
    readonly ptiVersionId: string | null,
    readonly objectives: readonly TemplateObjective[],
    readonly activities: readonly TemplateActivity[],
    readonly unaskedActivities: readonly UnaskedActivity[],
  ) {}

  /** DC-4: sem PTI vigente → só o relatório; nenhuma pergunta inventada. */
  static withoutProject(): DailyReportTemplate {
    return new DailyReportTemplate(null, [], [], []);
  }

  static build(
    ptiVersionId: string,
    objectives: readonly ObjectiveRow[],
    activities: readonly ActivityRow[],
    catalog: ScaleCatalog,
    omOptions: OmOptionsByItem = NO_OM_OPTIONS,
  ): DailyReportTemplate {
    const optionsOf = (kind: 'objective' | 'activity', id: string): readonly OmOption[] =>
      [...(omOptions.get(omItemKey(kind, id)) ?? [])].sort((x, y) => x.position - y.position);
    const askable = (code: string, options: readonly OmOption[]): boolean =>
      ASKABLE_KIND[catalog.get(code)?.answerKind as AnswerKind]?.(options.length > 0) ?? false;
    const withOptions = (code: string, options: readonly OmOption[]): { options?: readonly OmOption[] } =>
      catalog.get(code)?.answerKind === 'MULTI_CHOICE' ? { options } : {};
    const objs: TemplateObjective[] = [];
    for (const o of objectives) {
      // objetivo legado/manual (sem pergunta) fica de fora (DC-4); OM só entra com a lista de sinais do item (DC-9)
      const options = optionsOf('objective', o.id);
      if (o.question !== null && o.scaleCode !== null && askable(o.scaleCode, options)) {
        objs.push({ id: o.id, title: o.title, question: o.question, scaleCode: o.scaleCode, ...withOptions(o.scaleCode, options) });
      }
    }
    const acts: TemplateActivity[] = [];
    const unasked: UnaskedActivity[] = [];
    for (const a of activities) {
      const scaleCode = a.scaleCode ?? FALLBACK_ACTIVITY_SCALE;
      const options = optionsOf('activity', a.id);
      if (askable(scaleCode, options)) acts.push({ id: a.id, title: a.title, description: a.description, scaleCode, frequency: a.frequency, ...withOptions(scaleCode, options) });
      else unasked.push({ id: a.id, title: a.title, frequency: a.frequency });
    }
    return new DailyReportTemplate(ptiVersionId, objs, acts, unasked);
  }

  private item(kind: 'objective' | 'activity', id: string): TemplateObjective | TemplateActivity | undefined {
    const list: readonly (TemplateObjective | TemplateActivity)[] = kind === 'objective' ? this.objectives : this.activities;
    return list.find((i) => i.id === id);
  }

  /** Valida o envio contra o molde (design §Contrato). Lança `DailyReportError`; devolve nada. */
  validate(answers: readonly ReportAnswer[], catalog: ScaleCatalog): void {
    for (const a of answers) {
      const item = this.item(a.itemKind, a.itemId);
      if (item === undefined) throw new DailyReportError('item_not_in_pti');
      if (a.scaleCode !== item.scaleCode) throw new DailyReportError('scale_mismatch');
      const scale = catalog.get(item.scaleCode);
      if (!scale) throw new DailyReportError('scale_mismatch');
      ANSWER_RULES[a.answer.kind](a.answer as never, scale, item.options ?? []);
    }
    const answered = new Set(answers.filter((a) => a.itemKind === 'objective').map((a) => a.itemId));
    if (this.objectives.some((o) => !answered.has(o.id))) throw new DailyReportError('objective_answer_missing');
  }
}

// ── Regras por tipo de resposta (tabela, não cadeia de if) ──────────────────────────────────────────────────────────

/** OM (multi): o que cada opção-pai exige das picks. Tabela, não cadeia de if. */
const MULTI_OPTION_RULES: ReadonlyMap<string, (pickIds: readonly string[], options: readonly OmOption[]) => void> = new Map([
  ['NINGUNA', (pickIds: readonly string[]) => {
    if (pickIds.length > 0) throw new DailyReportError('om_selection_invalid');
  }],
  ['LISTA', (pickIds: readonly string[], options: readonly OmOption[]) => {
    if (pickIds.length < 1 || pickIds.length > MAX_OM_PICKS || new Set(pickIds).size !== pickIds.length) throw new DailyReportError('om_selection_invalid');
    const known = new Set(options.map((o) => o.id));
    if (pickIds.some((id) => !known.has(id))) throw new DailyReportError('om_option_unknown');
  }],
]);

const ANSWER_RULES: {
  [K in ScaleAnswer['kind']]: (answer: Extract<ScaleAnswer, { kind: K }>, scale: Scale, itemOptions: readonly OmOption[]) => void;
} = {
  choice: (answer, scale) => {
    if (scale.answerKind !== 'SINGLE_CHOICE') throw new DailyReportError('scale_mismatch');
    const option = scale.options.find((o) => o.code === answer.optionCode);
    if (!option) throw new DailyReportError('option_unknown');
    if (option.asksReason && answer.reasonCode === null) throw new DailyReportError('reason_required');
    if (answer.reasonCode !== null && (!option.asksReason || !scale.reasons.some((r) => r.code === answer.reasonCode))) {
      throw new DailyReportError('reason_not_allowed');
    }
  },
  count: (answer, scale) => {
    if (scale.answerKind !== 'COUNT') throw new DailyReportError('scale_mismatch');
    if (!Number.isInteger(answer.value) || answer.value < 0 || answer.value > 999) throw new DailyReportError('option_unknown');
  },
  multi: (answer, scale, itemOptions) => {
    if (scale.answerKind !== 'MULTI_CHOICE') throw new DailyReportError('scale_mismatch');
    const rule = MULTI_OPTION_RULES.get(answer.optionCode);
    if (!rule) throw new DailyReportError('option_unknown');
    rule(answer.pickIds, itemOptions);
  },
};

// ── Idempotência: "mesmo corpo" (retry) × "corpo diferente" (conflito) ─────────────────────────────────────────────────

export interface ReportContent {
  workerId: string;
  slotId: string;
  onDate: string;
  ptiVersionId: string | null;
  narrative: string;
  narrativeSource: 'TYPED' | 'DICTATED' | 'MIXED';
  deviceSubmittedAt: Date;
  appVersion: string;
  answers: readonly ReportAnswer[];
}

/** Chave do valor da resposta por tipo (tabela); as picks da OM entram ORDENADAS: a ordem em que o app as mandou não é conteúdo. */
const ANSWER_VALUE_KEY: { [K in ScaleAnswer['kind']]: (answer: Extract<ScaleAnswer, { kind: K }>) => string } = {
  choice: (a) => `c:${a.optionCode}:${a.reasonCode ?? ''}`,
  count: (a) => `n:${a.value}`,
  multi: (a) => `m:${a.optionCode}:${[...a.pickIds].sort().join(',')}`,
};

const answerKey = (a: ReportAnswer): string =>
  `${a.itemKind}|${a.itemId}|${a.scaleCode}|${(ANSWER_VALUE_KEY[a.answer.kind] as (x: ScaleAnswer) => string)(a.answer)}`;

/** Mesmo conteúdo (ordem das respostas e das picks não importa; instante comparado em ms). Pura. */
export function sameReportContent(a: ReportContent, b: ReportContent): boolean {
  const scalar =
    a.workerId === b.workerId && a.slotId === b.slotId && a.onDate === b.onDate && a.ptiVersionId === b.ptiVersionId &&
    a.narrative === b.narrative && a.narrativeSource === b.narrativeSource && a.appVersion === b.appVersion &&
    a.deviceSubmittedAt.getTime() === b.deviceSubmittedAt.getTime();
  if (!scalar || a.answers.length !== b.answers.length) return false;
  const keys = new Set(a.answers.map(answerKey));
  return b.answers.every((x) => keys.has(answerKey(x)));
}
