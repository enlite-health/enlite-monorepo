import { registry, z } from '../registry';
import { ErrorResponseSchema } from '../schemas/common';

const date = z.string().openapi({ example: '2027-01-04' });
const time = z.string().openapi({ example: '08:00' });
const firstName = z.string().openapi({ description: 'First name only. Read from the patient when the list is drawn, never stored in the notice.' });
const occurredAt = z.string().datetime().openapi({ description: 'To the millisecond. Send it back exactly as received to mark as read.' });
const base = { id: z.string().uuid(), occurred_at: occurredAt, read: z.boolean() };

const Notice = z.union([
  z.object({
    ...base,
    kind: z.literal('SHIFT_CHANGED'),
    shift: z.object({
      patient_first_name: firstName,
      weekday: z.number().int().min(0).max(6).nullable().openapi({ description: '0 = Sunday. Null when the change is of one date.' }),
      on_date: date.nullable(),
      times: z.array(z.object({ starts_at: time, ends_at: time, valid_from: date, valid_to: date.nullable() }))
        .openapi({ description: 'Her shifts there now. Empty = she has no shift on that day; a read failure is a 5xx.' }),
    }),
  }),
  z.object({
    ...base,
    kind: z.literal('DOCUMENT_EXPIRING'),
    document: z.object({
      type: z.enum(['criminal_record', 'liability_insurance', 'professional_registration']), expires_on: date, status: z.enum(['VALID', 'EXPIRING_SOON', 'EXPIRED']),
    }),
  }),
  z.object({
    ...base,
    kind: z.literal('SHIFT_REQUEST_ANSWERED'),
    shift_request: z.object({
      patient_first_name: firstName, on_date: date, starts_at: time, ends_at: time,
      decision: z.enum(['RELEASED', 'DECLINED']).openapi({ description: 'RELEASED = she is off that shift. DECLINED = the shift stays as it was.' }),
    }),
  }),
]);

const err = (description: string) => ({ description, content: { 'application/json': { schema: ErrorResponseSchema } } });
const code = (value: string, description: string) => ({ description, content: { 'application/json': { schema: z.object({ code: z.literal(value) }) } } });
const security = [{ firebaseAuth: [] }];
const tags = ['Worker · Notices'];
const path = '/api/workers/me/notices';
const common = {
  400: err('INVALID_REQUEST: any key outside the contract, in the body or in the query.'),
  401: err('Not authenticated.'),
  403: code('ACCOUNT_INACTIVE', 'Inactive account.'),
  500: err('Internal error.'),
};

registry.registerPath({
  method: 'get', path, tags, security,
  summary: 'Her own notices, newest first, up to 200',
  responses: { 200: { description: 'Notices.', content: { 'application/json': { schema: z.object({ items: z.array(Notice) }) } } }, ...common },
});

registry.registerPath({
  method: 'put', path: `${path}/{noticeId}/read`, tags, security,
  summary: 'Marks one notice as read (idempotent)',
  description: 'A notice that changed after `occurred_at` answers 204 and stays unread.',
  request: {
    params: z.object({ noticeId: z.string().uuid() }),
    body: { required: true, content: { 'application/json': { schema: z.object({ occurred_at: occurredAt }).strict() } } },
  },
  responses: { 204: { description: 'Done.' }, ...common, 404: code('NOTICE_NOT_FOUND', 'Unknown, or of someone else: the same answer.') },
});

registry.registerPath({
  method: 'put', path: `${path}/read`, tags, security,
  summary: 'Marks as read the notices she had on screen',
  description: 'Only what has not changed since. An unknown id, or of someone else, changes nothing and is not reported.',
  request: {
    body: { required: true, content: { 'application/json': { schema: z.object({ items: z.array(z.object({ id: z.string().uuid(), occurred_at: occurredAt }).strict()).min(1).max(200) }).strict() } } },
  },
  responses: { 204: { description: 'Done.' }, ...common },
});
