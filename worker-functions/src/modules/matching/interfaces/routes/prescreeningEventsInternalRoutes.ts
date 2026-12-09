/**
 * Rota interna dos eventos do serviço de pré-screening (spec 114, §9.2).
 *
 * Montada em `/api/internal` com `systemContextMiddleware('job:prescreening-events')` + `internalAuthMiddleware` no
 * `app.use` (`index.ts`): sem identidade de serviço, 403 antes de chegar aqui.
 *
 *  - `POST /prescreening/events`: push do Pub/Sub (`{ message: { data: base64(JSON do evento) } }`).
 *    200 `{ eventId, outcome }` (inclui duplicado) · 400 corpo que nunca será válido · 500 falha (o Pub/Sub reentrega).
 *
 * Log só com `eventId` e a causa segura; nenhum campo do corpo além disso.
 */
import { Router, Request, Response } from 'express';
import { routeClass } from '@modules/identity/permissions';
import type { PrescreeningEventResult, PrescreeningServiceEvent } from '../../domain/prescreeningEventContract';
import { prescreeningEventSchema } from '../schemas/prescreeningEventSchema';

const TAG = '[PrescreeningEvents:Route]';

/** Port mínimo do caso de uso `ProcessPrescreeningServiceEvent`. */
export interface IPrescreeningEventProcessor {
  execute(event: PrescreeningServiceEvent): Promise<PrescreeningEventResult>;
}

/** Decodifica o push; `null` se não for base64 de JSON que passa no schema estrito. */
function parsePushedEvent(body: unknown): PrescreeningServiceEvent | null {
  const data = (body as { message?: { data?: unknown } } | null)?.message?.data;
  if (typeof data !== 'string' || data.length === 0) return null;
  try {
    const parsed = prescreeningEventSchema.safeParse(JSON.parse(Buffer.from(data, 'base64').toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Só `code` do pg ou o nome do erro: a mensagem pode carregar valor da linha. */
function safeCause(err: unknown): string {
  const e = err as { code?: string; name?: string };
  return e?.code ? `code=${e.code}` : `name=${e?.name ?? 'Error'}`;
}

export function createPrescreeningEventsInternalRoutes(processor: IPrescreeningEventProcessor): Router {
  const router = Router();
  router.post('/prescreening/events', routeClass('service'), async (req: Request, res: Response) => {
    const event = parsePushedEvent(req.body);
    if (!event) {
      res.status(400).json({ error: 'Invalid push body' });
      return;
    }
    try {
      const result = await processor.execute(event);
      res.status(200).json({ eventId: event.eventId, outcome: result.outcome });
    } catch (err) {
      console.error(`${TAG} process failed | eventId=${event.eventId} | ${safeCause(err)}`);
      res.status(500).json({ error: 'Processing failed' });
    }
  });
  return router;
}
