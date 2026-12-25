import type { Request, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { logger } from '@shared/logging';
import { RequestChatPush, type ChatPushOutcome, type ChatPushSender } from '../../application/RequestChatPush';
import { PgWorkerDeviceRepository } from '../../infrastructure/PgWorkerDeviceRepository';

const paramsSchema = z.object({ personId: z.string().uuid() });
/** `strict`: identifiers only; any extra field (text, name, phone) is refused before the database is touched. */
const bodySchema = z.object({ conversationId: z.string().uuid() }).strict();

const TRANSIENT = [503, { code: 'PUSH_TRANSIENT' }] as const;
const RESPONSES: Record<ChatPushOutcome, readonly [number, object]> = {
  sent: [200, { status: 'sent' }],
  no_device: [200, { status: 'no_device' }],
  failed: [200, { status: 'failed' }],
  transient: TRANSIENT,
  person_not_found: [404, { code: 'PERSON_NOT_FOUND' }],
};

/** Logs carry the outcome and the error name only: no token, person, conversation or body. */
export class ChatPushController {
  constructor(private readonly useCase: RequestChatPush) {}

  /** The FCM sender comes from outside (`src/index.ts`; the test injects a double). */
  static fromPool(pool: Pool, sender: ChatPushSender): ChatPushController {
    return new ChatPushController(new RequestChatPush(new PgWorkerDeviceRepository(pool), sender));
  }

  async request(req: Request, res: Response): Promise<void> {
    const params = paramsSchema.safeParse(req.params);
    const body = bodySchema.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ code: 'INVALID_REQUEST' });
      return;
    }
    let response: readonly [number, object] = TRANSIENT;
    try {
      const outcome = await this.useCase.execute({ personId: params.data.personId, conversationId: body.data.conversationId });
      logger.info({ outcome }, '[chat-push] request');
      response = RESPONSES[outcome];
    } catch (error) {
      logger.error({ errorName: error instanceof Error ? error.name : 'error' }, '[chat-push] request failed');
    }
    res.status(response[0]).json(response[1]);
  }
}
