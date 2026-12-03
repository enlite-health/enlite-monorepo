/**
 * Resultado do webhook Talentum NO CARD do Kanban, gravado em `talentum_webhook_inbox.card_outcome` (spec 111).
 * A MESMA lista vive no CHECK da migration 606 — `tests/e2e/talentum-card-outcome-check.e2e.test.ts` trava os dois lados.
 * Só valores de linha PROCESSED: UNSUPPORTED / REJECTED_SCHEMA são estados da linha (`state`), não entram aqui.
 */
export const TALENTUM_CARD_OUTCOMES = [
  'CARD_MOVED',
  'CARD_SAME_STAGE',
  'CARD_KEPT_HIGHER_STAGE',
  'SKIPPED_NO_WORKER_OR_JOB',
  'SKIPPED_UNMAPPED_LABEL',
  'SKIPPED_LATE_EXPIRED',
  'SKIPPED_HUMAN_CONFLICT',
  'SKIPPED_AFTER_MANUAL',
  'SKIPPED_HUMAN_LAST',
  'SKIPPED_NO_VERDICT',
  'SKIPPED_VACANCY_INACTIVE',
  'JOB_POSTING_EVENT',
] as const;

export type TalentumCardOutcome = (typeof TALENTUM_CARD_OUTCOMES)[number];
