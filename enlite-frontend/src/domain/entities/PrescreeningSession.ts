export type PrescreeningSessionState = 'INITIATED' | 'IN_PROGRESS' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';
export interface PrescreeningQuestion { id: string; position: number; text: string }
export type PrescreeningIntent =
  | 'ANSWER' | 'OFF_TOPIC' | 'NOT_UNDERSTOOD' | 'REPEAT' | 'CHANGE_PREVIOUS' | 'HINT' | 'NO_ANSWER';
/** CRISIS only appears as the intent of the turn answer, never in `history[].intent` (nothing is recorded). */
export type PrescreeningTurnIntent = PrescreeningIntent | 'CRISIS';
/** Language of the interface; the service writes the deviation speech in it. */
export type PrescreeningLocale = 'es' | 'pt-BR';
export interface PrescreeningHistoryTurn {
  seq: number;
  intent: PrescreeningIntent;
  question: PrescreeningQuestion;
  target: PrescreeningQuestion | null;
  answerText: string | null;
  at: string;
}
export interface PrescreeningSessionView {
  sessionId: string;
  jobPostingId: string;
  state: PrescreeningSessionState;
  cancelReason: 'WORKER_WITHDREW' | 'VACANCY_CLOSED' | null;
  expiresAt: string;
  answered: number;
  total: number;
  nextQuestion: PrescreeningQuestion | null;
  intent: PrescreeningTurnIntent | null;
  turnSeq: number | null;
  activeQuestion: PrescreeningQuestion | null;
  history: PrescreeningHistoryTurn[];
  /** Only in the turn answer, only for a deviation; null = use the fixed safe phrase. Never stored, never persisted. */
  speech: string | null;
  /** true = show the assessment notice and NO question yet. Absent (older service) = no notice. */
  noticeRequired?: boolean;
  /** Version of the notice text to show (the service owns it); set only when `noticeRequired`. */
  noticeVersion?: string | null;
}
export interface OpenElsewhere { sessionId: string; jobPostingId: string; answered: number; total: number }
export type PrescreeningErrorCode =
  | 'TOKEN_MISSING' | 'TOKEN_INVALID' | 'TOKEN_EXPIRED' | 'REVOKED' | 'ACCOUNT_INACTIVE'
  | 'WORKER_NOT_ELIGIBLE' | 'SESSION_NOT_FOUND' | 'VACANCY_CLOSED' | 'SESSION_IN_PROGRESS'
  | 'UPSTREAM_UNAVAILABLE' | 'INVALID_ENVELOPE' | 'INTERNAL' | 'PRESCREENING_UNAVAILABLE' | 'UNKNOWN'
  | 'NOTICE_REQUIRED' | 'NOTICE_VERSION_STALE';

/** message = the code itself: never the server's text nor the answer text (RF-28). */
export class PrescreeningError extends Error {
  readonly code: PrescreeningErrorCode;
  readonly status: number;
  readonly missingFields?: string[];
  readonly openElsewhere?: OpenElsewhere;

  constructor(
    code: PrescreeningErrorCode,
    status: number,
    extras?: { missingFields?: string[]; openElsewhere?: OpenElsewhere },
  ) {
    super(code);
    this.name = 'PrescreeningError';
    this.code = code;
    this.status = status;
    this.missingFields = extras?.missingFields;
    this.openElsewhere = extras?.openElsewhere;
  }
}
