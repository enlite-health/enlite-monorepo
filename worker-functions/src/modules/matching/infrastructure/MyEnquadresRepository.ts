import type { PoolClient } from 'pg';
import { activeEnquadreParticipationSql } from './activeEnquadreParticipation';

export interface MyEnquadreRow {
  event_id: string;
  starts_at: Date;
  ends_at: Date;
  case_number: number | null;
  meet_link: string | null;
  worker_response: 'confirmed' | 'declined' | null;
  worker_responded_at: Date | null;
}

export type RespondRefusal = 'ENQUADRE_NOT_FOUND' | 'ENQUADRE_NOT_OPEN' | 'ENQUADRE_STARTED';

// O prestador sai SEMPRE do auth_uid do token ($1), nunca de parâmetro do cliente (F8). Fundido: sem linha, nada casa.
export const ME = `(SELECT w.id FROM workers w WHERE w.auth_uid = $1 AND w.merged_into_id IS NULL)`;
// Origem `google` (DF-11): o importador já resolveu o prestador pelo e-mail do convidado; mesmas recusas, outro jeito de achar o dono.
const ME_BY_ID = `(SELECT w.id FROM workers w WHERE w.id = $1::uuid AND w.merged_into_id IS NULL)`;
const CASE_NUMBER = `(SELECT jp.case_number FROM job_postings jp WHERE jp.id = ev.job_posting_id)`;

/**
 * MyEnquadresRepository (spec 119 §9.2) — convocatórias de encuadre do PRÓPRIO prestador. "Participação ativa" vem do
 * helper único (DF-6). A resposta mora na participação (`worker_response`); não é desistência da vaga nem presença.
 */
export class MyEnquadresRepository {
  async list(client: PoolClient, authUid: string): Promise<MyEnquadreRow[]> {
    const { rows } = await client.query<MyEnquadreRow>(
      `SELECT ev.id AS event_id, ev.starts_at, ev.ends_at, ${CASE_NUMBER} AS case_number, ev.meet_link,
              ep.worker_response, ep.worker_responded_at
         FROM enquadre_event_participants ep
         JOIN enquadre_events ev ON ev.id = ep.event_id
        WHERE ep.worker_id = ${ME}
          AND ${activeEnquadreParticipationSql('ep')}
          AND ev.ends_at > now()
        ORDER BY ev.starts_at, ev.id`,
      [authUid],
    );
    return rows;
  }

  /** Um único UPDATE ... FROM ... RETURNING; 0 linhas = `null` (quem chama decide a recusa com `diagnose`). */
  async respond(client: PoolClient, authUid: string, eventId: string, response: string): Promise<MyEnquadreRow | null> {
    return this.respondAs(client, ME, authUid, eventId, response);
  }

  async respondByWorkerId(client: PoolClient, workerId: string, eventId: string, response: string): Promise<MyEnquadreRow | null> {
    return this.respondAs(client, ME_BY_ID, workerId, eventId, response);
  }

  private async respondAs(client: PoolClient, me: string, who: string, eventId: string, response: string): Promise<MyEnquadreRow | null> {
    const { rows } = await client.query<MyEnquadreRow>(
      `UPDATE enquadre_event_participants ep
          SET worker_response = $3::text, worker_responded_at = now()
         FROM enquadre_events ev
        WHERE ev.id = ep.event_id
          AND ev.id = $2::uuid
          AND ev.status = 'open'
          AND now() < ev.starts_at
          AND ${activeEnquadreParticipationSql('ep')}
          AND ep.worker_id = ${me}
      RETURNING ev.id AS event_id, ev.starts_at, ev.ends_at, ${CASE_NUMBER} AS case_number, ev.meet_link,
                ep.worker_response, ep.worker_responded_at`,
      [who, eventId, response],
    );
    return rows[0] ?? null;
  }

  /** Mesma transação do `respond`, SEM o helper: a ordem 1-4 da §9.2 (a participação ativa vence a liberada). */
  async diagnose(client: PoolClient, authUid: string, eventId: string): Promise<RespondRefusal> {
    return this.diagnoseAs(client, ME, authUid, eventId);
  }

  async diagnoseByWorkerId(client: PoolClient, workerId: string, eventId: string): Promise<RespondRefusal> {
    return this.diagnoseAs(client, ME_BY_ID, workerId, eventId);
  }

  private async diagnoseAs(client: PoolClient, me: string, who: string, eventId: string): Promise<RespondRefusal> {
    const { rows } = await client.query<{ status: string; released_at: Date | null; started: boolean }>(
      `SELECT ev.status, ep.released_at, (now() >= ev.starts_at) AS started
         FROM enquadre_events ev
         JOIN enquadre_event_participants ep ON ep.event_id = ev.id AND ep.worker_id = ${me}
        WHERE ev.id = $2::uuid
        ORDER BY (ep.released_at IS NULL) DESC, ep.created_at DESC
        LIMIT 1`,
      [who, eventId],
    );
    const r = rows[0];
    if (!r) return 'ENQUADRE_NOT_FOUND';
    if (r.status !== 'open') return 'ENQUADRE_NOT_OPEN';
    if (r.released_at !== null) return 'ENQUADRE_NOT_FOUND';
    return r.started ? 'ENQUADRE_STARTED' : 'ENQUADRE_NOT_FOUND';
  }
}
