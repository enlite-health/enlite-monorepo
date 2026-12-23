/**
 * Zod of the shift change request (spec 133, B2), the caregiver's side and coordination's. `.strict()`: an unknown key, even `comment: null`, is refused and never
 * ignored, so she is not led to believe that coordination read what she wrote. Errors go out only through `issuePaths`, never with a value.
 */
import { z } from 'zod';

/** iOS writes uuids in upper case; the derived occurrence id is lower case. */
const uuid = z.string().uuid().toLowerCase();

export const shiftChangeRequestIdParamSchema = uuid;

export const submitShiftChangeRequestSchema = z
  .object({
    occurrenceId: uuid,
    kind: z.enum(['TIME', 'CANCEL', 'OTHER']),
    deviceSubmittedAt: z.string().datetime({ offset: true }),
    appVersion: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/),
  })
  .strict();

/** `<on_date>_<request id>` of the last row read: checked here because a broken one would reach the database as a cast error. */
const isQueueCursor = (value: string): boolean => {
  const [onDate, id, ...rest] = value.split('_');
  return rest.length === 0 && z.string().date().safeParse(onDate).success && uuid.safeParse(id).success;
};

export const shiftChangeQueueQuerySchema = z
  .object({
    country: z.string().regex(/^[A-Z]{2}$/).optional(),
    filter: z.enum(['open', 'lapsed', 'decided']).default('open'),
    cursor: z.string().refine(isQueueCursor).optional(),
  })
  .strict();

export const declineShiftChangeSchema = z.object({}).strict();

/** `reasonCode` is `unknown` so that a missing one is the 422 of the catalog; `substituteWorkerId: null` = nobody yet, and must be said. */
export const releaseShiftChangeSchema = z.object({ reasonCode: z.unknown(), substituteWorkerId: uuid.nullable() }).strict();
