/**
 * Zod of the caregiver's shift change request (spec 133, B2). `.strict()`: an unknown key, even `comment: null`, is refused and never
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
