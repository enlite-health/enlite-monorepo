import type { Pool, PoolClient } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { MyEnquadresRepository, type MyEnquadreRow, type RespondRefusal } from '../infrastructure/MyEnquadresRepository';

export const ENQUADRE_RESPONSES = ['confirmed', 'declined'] as const;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type EnquadreResponse = (typeof ENQUADRE_RESPONSES)[number];

export interface MyEnquadreItem {
  eventId: string;
  startsAt: string;
  endsAt: string;
  caseNumber: string | null;
  meetLink: string | null;
  workerResponse: EnquadreResponse | null;
  workerRespondedAt: string | null;
}

export type RespondResult = { ok: true; item: MyEnquadreItem } | { ok: false; code: RespondRefusal | 'INVALID_RESPONSE' };

export function toMyEnquadreItem(r: MyEnquadreRow): MyEnquadreItem {
  return {
    eventId: r.event_id,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
    caseNumber: r.case_number === null ? null : String(r.case_number),
    meetLink: r.meet_link,
    workerResponse: r.worker_response,
    workerRespondedAt: r.worker_responded_at ? r.worker_responded_at.toISOString() : null,
  };
}

/** GET /api/workers/me/enquadres — convocatórias ativas e não terminadas, por início crescente. */
export class ListMyEnquadres {
  constructor(private readonly pool: Pool, private readonly repo = new MyEnquadresRepository()) {}

  async execute(authUid: string): Promise<{ enquadres: MyEnquadreItem[] }> {
    const rows = await withActorContext(this.pool, (c) => this.repo.list(c, authUid));
    return { enquadres: rows.map(toMyEnquadreItem) };
  }
}

/** PUT /api/workers/me/enquadres/:eventId/response — regra de recusa (RF-5) numa só transação. */
export class RespondToEnquadre {
  constructor(private readonly pool: Pool, private readonly repo = new MyEnquadresRepository()) {}

  async execute(authUid: string, eventId: string, response: unknown): Promise<RespondResult> {
    if (typeof response !== 'string' || !(ENQUADRE_RESPONSES as readonly string[]).includes(response)) {
      return { ok: false, code: 'INVALID_RESPONSE' };
    }
    // :eventId que não é uuid nunca casa: mesma resposta de evento inexistente (depois do 400 de corpo inválido).
    if (!UUID_RE.test(eventId)) return { ok: false, code: 'ENQUADRE_NOT_FOUND' };
    return withActorContext(this.pool, async (c): Promise<RespondResult> => {
      const row = await this.repo.respond(c, authUid, eventId, response);
      if (row) return { ok: true, item: toMyEnquadreItem(row) };
      return { ok: false, code: await this.repo.diagnose(c, authUid, eventId) };
    });
  }

  /**
   * Origem `google` (DF-11): mesmas recusas (evento aberto, não começou, participação ativa), prestador já resolvido
   * pelo importador. Roda na transação do chamador, para gravar a resposta e o `calendar_rsvp_seen` juntos.
   */
  async executeFromGoogle(c: PoolClient, workerId: string, eventId: string, response: EnquadreResponse): Promise<RespondResult> {
    const row = await this.repo.respondByWorkerId(c, workerId, eventId, response);
    if (row) return { ok: true, item: toMyEnquadreItem(row) };
    return { ok: false, code: await this.repo.diagnoseByWorkerId(c, workerId, eventId) };
  }
}
