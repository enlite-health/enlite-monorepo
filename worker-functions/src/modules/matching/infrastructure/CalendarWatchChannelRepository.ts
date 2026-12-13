import type { PoolClient } from 'pg';

export interface CalendarWatchChannel {
  id: string;
  calendar_id: string;
  channel_id: string;
  resource_id: string;
  token_sha256: string;
  expires_at: Date;
  sync_token: string | null;
  created_at: Date;
  stopped_at: Date | null;
}

export interface NewCalendarWatchChannel {
  calendarId: string;
  channelId: string;
  resourceId: string;
  tokenSha256: string;
  expiresAt: Date;
}

/**
 * CalendarWatchChannelRepository (spec 119 §9.6) — canais de watch do Calendar. Um vivo por agenda: o índice parcial
 * `calendar_watch_channels_one_live` é o dono da regra (aqui não há checagem em código). Quem chama abre a transação
 * (`replace` são 2 comandos que só valem juntos). Nunca DELETE: canal encerrado fica com `stopped_at`.
 */
export class CalendarWatchChannelRepository {
  async findLive(client: PoolClient, calendarId: string): Promise<CalendarWatchChannel | null> {
    const { rows } = await client.query<CalendarWatchChannel>(
      `SELECT * FROM calendar_watch_channels WHERE calendar_id = $1 AND stopped_at IS NULL`,
      [calendarId],
    );
    return rows[0] ?? null;
  }

  /** Webhook: o canal vivo pelo `X-Goog-Channel-ID`. Encerrado ou desconhecido = `null`. */
  async findLiveByChannelId(client: PoolClient, channelId: string): Promise<CalendarWatchChannel | null> {
    const { rows } = await client.query<CalendarWatchChannel>(
      `SELECT * FROM calendar_watch_channels WHERE channel_id = $1 AND stopped_at IS NULL`,
      [channelId],
    );
    return rows[0] ?? null;
  }

  /**
   * Troca atômica (renovação): encerra o canal vivo e abre o novo, que herda o `sync_token`. Devolve o canal
   * encerrado (para o `channels.stop` no Google) ou `null` se não havia vivo. Exige transação aberta pelo chamador.
   */
  async replace(client: PoolClient, next: NewCalendarWatchChannel): Promise<{ stopped: CalendarWatchChannel | null; created: CalendarWatchChannel }> {
    const old = await client.query<CalendarWatchChannel>(
      `UPDATE calendar_watch_channels SET stopped_at = now() WHERE calendar_id = $1 AND stopped_at IS NULL RETURNING *`,
      [next.calendarId],
    );
    const stopped = old.rows[0] ?? null;
    const ins = await client.query<CalendarWatchChannel>(
      `INSERT INTO calendar_watch_channels (calendar_id, channel_id, resource_id, token_sha256, expires_at, sync_token)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [next.calendarId, next.channelId, next.resourceId, next.tokenSha256, next.expiresAt, stopped?.sync_token ?? null],
    );
    return { stopped, created: ins.rows[0] };
  }

  /** `null` = próxima leitura é completa (410 ou canal novo sem cursor). Só mexe em canal vivo. */
  async setSyncToken(client: PoolClient, channelId: string, syncToken: string | null): Promise<boolean> {
    const r = await client.query(
      `UPDATE calendar_watch_channels SET sync_token = $2 WHERE channel_id = $1 AND stopped_at IS NULL`,
      [channelId, syncToken],
    );
    return (r.rowCount ?? 0) === 1;
  }

  /** Encerra sem abrir outro (agenda sem evento `open`). Idempotente: já encerrado = false. */
  async stop(client: PoolClient, channelId: string): Promise<boolean> {
    const r = await client.query(
      `UPDATE calendar_watch_channels SET stopped_at = now() WHERE channel_id = $1 AND stopped_at IS NULL`,
      [channelId],
    );
    return (r.rowCount ?? 0) === 1;
  }
}
