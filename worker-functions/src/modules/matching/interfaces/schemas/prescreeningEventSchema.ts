import { z } from 'zod';
import {
  PRESCREENING_EVENT_TYPES, PRESCREENING_EVENT_VERDICTS, PRESCREENING_EVENT_SOURCES, PRESCREENING_SCORE_MAX,
} from '../../domain/prescreeningEventContract';

/** Só ids e enums (§9.2): campo extra, como resposta ou nome, é rejeitado (CA-10). */
export const prescreeningEventSchema = z.object({
  eventId: z.string().uuid(),
  type: z.enum(PRESCREENING_EVENT_TYPES),
  sessionId: z.string().uuid(),
  workerId: z.string().uuid(),
  jobPostingId: z.string().uuid(),
  verdict: z.enum(PRESCREENING_EVENT_VERDICTS).nullable(),
  score: z.number().min(0).max(PRESCREENING_SCORE_MAX).nullable(),
  source: z.enum(PRESCREENING_EVENT_SOURCES),
  occurredAt: z.string().datetime({ offset: true }),
}).strict();
