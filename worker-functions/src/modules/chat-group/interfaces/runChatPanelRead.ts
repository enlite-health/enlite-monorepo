/** Shared shell of the panel's chat reads sent by POST: body and actor checks, typed refusals, 500 with report. */
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { AuthMiddleware } from '@modules/identity';
import { reportError, toSafeError } from '@shared/logging';

export type Refusal = [new () => Error, number, string];

export async function runChatPanelRead<T>(
  req: Request,
  res: Response,
  options: { schema: z.ZodType<T>; source: string; refusals: Refusal[] },
  handle: (body: T, actorUid: string) => Promise<void>,
): Promise<void> {
  const body = options.schema.safeParse(req.body);
  if (!body.success) return void res.status(400).json({ success: false, code: 'INVALID_BODY' });
  const actorUid = AuthMiddleware.getAuthContext(req)?.principal.id;
  if (!actorUid) return void res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
  try {
    await handle(body.data, actorUid);
  } catch (err: unknown) {
    const refusal = options.refusals.find(([type]) => err instanceof type);
    // A refusal for a failed dependency (5xx) is reported with what caused it; the others are the caller's.
    if (refusal && refusal[1] >= 500) reportError(toSafeError((err as Error).cause ?? err), { source: options.source });
    if (refusal) return void res.status(refusal[1]).json({ success: false, code: refusal[2] });
    reportError(toSafeError(err), { source: options.source });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
}
