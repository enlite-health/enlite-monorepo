import { registry, z } from '../registry';
import { ErrorResponseSchema } from '../schemas/common';

const err = (description: string) => ({ description, content: { 'application/json': { schema: ErrorResponseSchema } } });

registry.registerPath({
  method: 'post',
  path: '/api/admin/chat/case-labels',
  tags: ['Admin · Chat'],
  summary: 'Case number and patient name of each chat conversation, by its external reference',
  description: 'Writes nothing. The patient name needs `patient_identity:read`; without it `patientName` is null and `patientNameRedacted` true. An unknown reference, one of a country outside the scope and one of a deleted patient are absent from the answer.',
  security: [{ firebaseAuth: [] }],
  request: {
    body: { content: { 'application/json': { schema: z.object({ refs: z.array(z.string().uuid()).min(1).max(100) }).strict() } } },
  },
  responses: {
    200: {
      description: 'One label per reference found.',
      content: {
        'application/json': {
          schema: z.object({
            success: z.literal(true),
            data: z.object({
              labels: z.array(z.object({
                ref: z.string().uuid(),
                caseNumber: z.number().nullable(),
                patientName: z.string().nullable(),
                patientNameRedacted: z.boolean(),
              })),
            }),
          }),
        },
      },
    },
    400: err('INVALID_BODY: 1 to 100 uuids in `refs` and no other key.'),
    401: err('Not authenticated.'),
    403: err('Without `patient_chat:join`, or COUNTRY_SCOPE_REQUIRED.'),
    500: err('Internal error.'),
  },
});

const rosterParticipant = z.object({
  account: z.string().nullable(),
  role: z.enum(['member', 'staff', 'agent', 'bot']),
  name: z.string().nullable(),
  redacted: z.boolean(),
  shifts: z.array(z.object({ weekdays: z.array(z.number().int().min(0).max(6)), start: z.string(), end: z.string() })),
});

registry.registerPath({
  method: 'post',
  path: '/api/admin/chat/participants',
  tags: ['Admin · Chat'],
  summary: 'Names, roles and shifts of the participants of one chat conversation',
  description:
    'Writes nothing but the contact-access trail. Provider names need `worker_contact:read` (`redacted: true` without it), shifts need ' +
    '`patient_services:read` and `patientId` needs `patient:read`. `name: null` with `redacted: false` means the record has no name.',
  security: [{ firebaseAuth: [] }],
  request: {
    body: { content: { 'application/json': { schema: z.object({ conversationId: z.string().uuid(), ref: z.string().uuid() }).strict() } } },
  },
  responses: {
    200: {
      description: 'Every active participant, including who never entered the chat (`account: null`).',
      content: {
        'application/json': {
          schema: z.object({
            success: z.literal(true),
            data: z.object({ patientId: z.string().uuid().nullable(), participants: z.array(rosterParticipant) }),
          }),
        },
      },
    },
    400: err('INVALID_BODY: `conversationId` and `ref` uuids and no other key.'),
    401: err('Not authenticated.'),
    403: err(
      'Without `patient_chat:join`; NOT_PARTICIPANT: the caller is not in the conversation; REF_MISMATCH: the conversation is not ' +
        'linked to `ref`.',
    ),
    404: err('CONVERSATION_NOT_FOUND: no such conversation, or deleted.'),
    500: err('Internal error.'),
    503: err('CHAT_UNAVAILABLE: this environment has no chat-service.'),
  },
});
