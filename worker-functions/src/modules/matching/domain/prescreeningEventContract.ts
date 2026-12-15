import { TALENTUM_CARD_OUTCOMES } from './TalentumCardOutcome';

export const PRESCREENING_EVENT_TYPES = ['INITIATED', 'IN_PROGRESS', 'COMPLETED', 'ANALYZED', 'EXPIRED', 'WITHDRAWN'] as const;
export const PRESCREENING_EVENT_VERDICTS = ['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT', 'PENDING', 'EXPIRED'] as const;
export const PRESCREENING_EVENT_SOURCES = ['engine', 'timer', 'worker'] as const;
// 11 desfechos de card que já existem (todos menos JOB_POSTING_EVENT, que é de vaga) + 2 do caminho novo = 13
export const PRESCREENING_EVENT_OUTCOMES = [
  ...TALENTUM_CARD_OUTCOMES.filter((o) => o !== 'JOB_POSTING_EVENT'),
  'SKIPPED_STALE_EVENT', 'SKIPPED_WITHDRAWN',
] as const;

export type PrescreeningEventType = (typeof PRESCREENING_EVENT_TYPES)[number];
export type PrescreeningEventVerdict = (typeof PRESCREENING_EVENT_VERDICTS)[number];
export type PrescreeningEventSource = (typeof PRESCREENING_EVENT_SOURCES)[number];
export type PrescreeningEventOutcome = (typeof PRESCREENING_EVENT_OUTCOMES)[number];
export type PrescreeningEventResult = { outcome: PrescreeningEventOutcome | 'DUPLICATE_EVENT' }; // DUPLICATE_EVENT nunca é gravado

export interface PrescreeningServiceEvent {
  eventId: string;
  type: PrescreeningEventType;
  sessionId: string;
  workerId: string;
  jobPostingId: string;
  verdict: PrescreeningEventVerdict | null;
  score: number | null;
  source: PrescreeningEventSource;
  occurredAt: string;
}

/** Teto da nota 0–10: dono único no monólito. O CHECK da migration 608 e o serviço repetem o número; a amarração é por teste. */
export const PRESCREENING_SCORE_MAX = 10;

/** Nota 0–10 do evento = `match_score` 0–10 (identidade, 2 casas, trava em [0, 10]); sem nota = null, nunca 0 (D-21). */
export const matchScoreOf = (score: number | null): number | null =>
  (score == null ? null : Math.min(PRESCREENING_SCORE_MAX, Math.max(0, Math.round(score * 100) / 100)));

/** Só o ANALYZED fala da nota (`null` nele = motor não determinou, apaga); nos demais tipos o `null` é "não se aplica" e a nota existente fica. */
export const overwritesScore = (type: PrescreeningEventType): boolean => type === 'ANALYZED';

export const toFunnelInput = (e: PrescreeningServiceEvent) =>
  ({ subtype: e.type, data: { response: { statusLabel: e.verdict ?? undefined } } });
