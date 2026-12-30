import { registry, z } from '../registry';
import { ErrorResponseSchema } from '../schemas/common';

const err = (description: string) => ({ description, content: { 'application/json': { schema: ErrorResponseSchema } } });

registry.registerPath({
  method: 'post',
  path: '/api/admin/chat/case-labels',
  tags: ['Admin · Chat'],
  summary: 'Case number of each chat conversation, by its external reference',
  description: 'Writes nothing. An unknown reference, one of a country outside the scope and one of a deleted patient are absent from the answer.',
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
            data: z.object({ labels: z.array(z.object({ ref: z.string().uuid(), caseNumber: z.number().nullable() })) }),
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
