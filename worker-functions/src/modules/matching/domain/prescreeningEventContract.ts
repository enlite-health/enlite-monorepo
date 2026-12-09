import { TALENTUM_CARD_OUTCOMES } from './TalentumCardOutcome';

export const PRESCREENING_EVENT_TYPES = ['INITIATED', 'IN_PROGRESS', 'COMPLETED', 'ANALYZED', 'EXPIRED', 'STATUS_CHANGED', 'WITHDRAWN'] as const;
export const PRESCREENING_EVENT_VERDICTS = ['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT', 'PENDING', 'EXPIRED'] as const;
export const PRESCREENING_EVENT_SOURCES = ['engine', 'human', 'timer', 'worker'] as const;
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

/** Nota 0–10 do evento → `match_score` 0–100 (null = 0, como o caminho antigo). */
export const matchScoreOf = (score: number | null): number =>
  (score == null ? 0 : Math.min(100, Math.max(0, Math.round(score * 1000) / 100)));

export const toFunnelInput = (e: PrescreeningServiceEvent) =>
  ({ subtype: e.type, data: { response: { statusLabel: e.verdict ?? undefined, source: e.source === 'human' ? 'MANUAL' : undefined } } });
