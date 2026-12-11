/** Cópia das perguntas de UMA vaga no prescreening-service (spec 114, T022). Puro: sem I/O. */
export type ResponseKind = 'text' | 'audio';

export interface QuestionnaireCopyQuestion {
  position: number; // 1..n, pela ordem recebida
  text: string;
  expectedResponse: string;
  weight: number; // 1..10
  required: boolean; // "eliminatória"
  analyzed: boolean;
  earlyStoppage: boolean;
  responseTypes: ResponseKind[];
  lowAnchor: string | null; // exemplo que NÃO cumpre (D-22); sempre presente na cópia enviada, NULL = sem exemplo
}

/** O que o serviço devolve no PUT: sem `lowAnchor` (o zod `.strict()` do monólito em produção rejeitaria o campo; D-22). */
export type QuestionnaireCopyStoredQuestion = Omit<QuestionnaireCopyQuestion, 'lowAnchor'>;

export interface QuestionnaireCopyStored {
  jobPostingId: string;
  version: number;
  publishedAt: string;
  questions: QuestionnaireCopyStoredQuestion[];
}

/** `rows` = o que `loadQuestionnaireCopyRows` devolve (já ordenado). */
export function toQuestionnaireCopyQuestions(
  rows: ReadonlyArray<{ question: string; desiredResponse: string; weight: number; required: boolean; analyzed: boolean; earlyStoppage: boolean; responseType: ResponseKind[]; lowAnchor: string | null }>,
): QuestionnaireCopyQuestion[] {
  return rows.map((r, i) => ({
    position: i + 1,
    text: r.question,
    expectedResponse: r.desiredResponse,
    weight: r.weight,
    required: r.required,
    analyzed: r.analyzed,
    earlyStoppage: r.earlyStoppage,
    responseTypes: [...r.responseType],
    lowAnchor: r.lowAnchor,
  }));
}

const sameSet = (a: ResponseKind[], b: ResponseKind[]) => a.length === b.length && a.every((x) => b.includes(x));

/** A âncora fica FORA da comparação (o serviço não a devolve; limite aceito da D-22). Diferenças SEM texto: `['count']`, `['2.text']`, `['4.missing']`…; `[]` = iguais. Compara por `position`. */
export function diffQuestionnaireCopy(sent: ReadonlyArray<QuestionnaireCopyStoredQuestion>, received: ReadonlyArray<QuestionnaireCopyStoredQuestion>): string[] {
  if (sent.length !== received.length) return ['count'];
  const diffs: string[] = [];
  const byPos = new Map(received.map((q) => [q.position, q]));
  for (const s of sent) {
    const r = byPos.get(s.position);
    if (!r) { diffs.push(`${s.position}.missing`); continue; }
    if (s.text !== r.text) diffs.push(`${s.position}.text`);
    if (s.expectedResponse !== r.expectedResponse) diffs.push(`${s.position}.expectedResponse`);
    if (s.weight !== r.weight) diffs.push(`${s.position}.weight`);
    if (s.required !== r.required) diffs.push(`${s.position}.required`);
    if (s.analyzed !== r.analyzed) diffs.push(`${s.position}.analyzed`);
    if (s.earlyStoppage !== r.earlyStoppage) diffs.push(`${s.position}.earlyStoppage`);
    if (!sameSet(s.responseTypes, r.responseTypes)) diffs.push(`${s.position}.responseTypes`);
  }
  return diffs;
}
