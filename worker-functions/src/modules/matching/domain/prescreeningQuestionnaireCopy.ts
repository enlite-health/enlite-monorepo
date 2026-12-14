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
}

export interface QuestionnaireCopyStored {
  jobPostingId: string;
  version: number;
  publishedAt: string;
  questions: QuestionnaireCopyQuestion[];
}

/** `rows` = o que `loadLocalPrescreeningQuestions` devolve (já ordenado). */
export function toQuestionnaireCopyQuestions(
  rows: ReadonlyArray<{ question: string; desiredResponse: string; weight: number; required: boolean; analyzed: boolean; earlyStoppage: boolean; responseType: ResponseKind[] }>,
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
  }));
}

const sameSet = (a: ResponseKind[], b: ResponseKind[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Diferenças SEM texto: `['count']`, `['2.text']`, `['4.missing']`…; `[]` = iguais. Compara por `position`. */
export function diffQuestionnaireCopy(sent: QuestionnaireCopyQuestion[], received: QuestionnaireCopyQuestion[]): string[] {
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
