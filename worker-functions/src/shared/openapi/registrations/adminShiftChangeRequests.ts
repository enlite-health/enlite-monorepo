import { registry, z } from '../registry';
import { ErrorResponseSchema } from '../schemas/common';

const QueueItem = z.object({
  id: z.string().uuid(),
  workerId: z.string().uuid(),
  workerName: z.string().nullable(),
  caseNumber: z.number().nullable(),
  patientId: z.string().uuid(),
  serviceId: z.string().uuid(),
  onDate: z.string().openapi({ description: 'YYYY-MM-DD' }),
  startTime: z.string(),
  endTime: z.string(),
  kind: z.enum(['TIME', 'CANCEL', 'OTHER']),
  receivedAt: z.string(),
  status: z.enum(['OPEN', 'LAPSED', 'RELEASED', 'DECLINED']),
  lapsedCause: z.enum(['REPLACED', 'SHIFT_STARTED', 'SHIFT_NO_LONGER_HERS']).nullable().openapi({ description: 'Only with `LAPSED`. A `REPLACED` request is in no filter: the one that replaced it is.' }),
  decidedAt: z.string().nullable(),
});

const err = (description: string) => ({ description, content: { 'application/json': { schema: ErrorResponseSchema } } });
const ok = <T extends z.ZodTypeAny>(description: string, data: T) => ({
  description,
  content: { 'application/json': { schema: z.object({ success: z.literal(true), data }) } },
});
const security = [{ firebaseAuth: [] }];
const tags = ['Admin · Shift change requests'];
const path = '/api/admin/shift-change-requests';
const params = z.object({ requestId: z.string().uuid() });
const refused = {
  400: err('INVALID_BODY: any key outside the contract. There is no free text.'),
  401: err('Not authenticated.'),
  403: err('Without `patient_itinerary:update`, or COUNTRY_SCOPE_REQUIRED.'),
  404: err('NOT_FOUND: unknown, or of a country outside the scope.'),
  500: err('Internal error.'),
};

registry.registerPath({
  method: 'get',
  path,
  tags,
  summary: 'Queue of the shift change requests made by the caregivers',
  description: 'The status is derived, so a page can be short, or empty, with `nextCursor` filled: only `null` means the end.',
  security,
  request: {
    query: z.object({
      country: z.string().regex(/^[A-Z]{2}$/).optional().openapi({ description: 'One of the actor countries. Default: the first.' }),
      filter: z.enum(['open', 'lapsed', 'decided']).optional().openapi({ description: 'Default `open`, the nearest shift first; the others, the most recent first.' }),
      cursor: z.string().optional().openapi({ description: '`nextCursor` of the previous page.' }),
    }),
  },
  responses: {
    200: ok('One page.', z.object({ country: z.string(), countries: z.array(z.string()), items: z.array(QueueItem), nextCursor: z.string().nullable() })),
    400: err('INVALID_QUERY'),
    401: refused[401],
    403: refused[403],
    500: refused[500],
  },
});

registry.registerPath({
  method: 'post',
  path: `${path}/{requestId}/decline`,
  tags,
  summary: 'Declines the request: the shift stays as it is',
  security,
  request: { params },
  responses: {
    ...refused,
    200: ok('Declined.', z.object({ id: z.string().uuid(), status: z.literal('DECLINED') })),
    409: err('shift_change_already_decided | shift_change_request_lapsed (started, no longer hers, or replaced).'),
  },
});

registry.registerPath({
  method: 'post',
  path: `${path}/{requestId}/release`,
  tags,
  summary: 'Releases the caregiver from the shift, with or without a substitute',
  description: 'Titular: opens the absence. Substitute: leaves the absence she covers. The answer and the effect are one transaction.',
  security,
  request: {
    params,
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            reasonCode: z.string().openapi({ description: '`code` of an ACTIVE item of the exit reasons catalog.' }),
            substituteWorkerId: z.string().uuid().nullable().openapi({ description: 'Required. `null` = nobody yet.' }),
          }).strict(),
        },
      },
    },
  },
  responses: {
    ...refused,
    200: ok('Released.', z.object({
      id: z.string().uuid(),
      status: z.literal('RELEASED'),
      presenceUnverified: z.literal(true).optional().openapi({ description: 'Attendance did not answer: a check-in of today could not be ruled out.' }),
    })),
    409: err('shift_change_already_decided | shift_change_request_lapsed | CHECK_IN_ALREADY_REGISTERED | ABSENCE_ALREADY_EXISTS | ITINERARY_OVERLAP.'),
    422: err('REASON_REQUIRED | REASON_INVALID | substitute_is_requester | NOT_SELECTED_FOR_SERVICE | the other itinerary absence refusals.'),
  },
});
