import type { Pool, PoolClient } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { logger } from '@shared/logging';
import { CalendarRsvpRepository } from '../infrastructure/CalendarRsvpRepository';
import { CalendarWatchChannelRepository } from '../infrastructure/CalendarWatchChannelRepository';
import { SyncTokenExpired, type CalendarEventsPage } from '../infrastructure/GoogleCalendarWatchGateway';
import { RespondToEnquadre, type EnquadreResponse } from './MyEnquadresUseCases';

/** Só `accepted`/`declined` viram resposta (DF-11); `needsAction` e `tentative` só movem o cursor. */
const GOOGLE_TO_RESPONSE: Record<string, EnquadreResponse | undefined> = { accepted: 'confirmed', declined: 'declined' };
const KNOWN_STATUS = new Set(['needsAction', 'accepted', 'declined', 'tentative']);
const FIRST_READ_WINDOW_MS = 86_400_000; // timeMin = now − 1 dia (o syncToken herda o filtro)

export interface ImportRsvpsGateway {
  listEvents(input: { calendarId: string; syncToken?: string | null; timeMin?: Date }): Promise<CalendarEventsPage>;
}

export interface ImportResult {
  channel: boolean;
  applied: number;
  seenOnly: number;
}

const norm = (e: string | null | undefined) => (e ?? '').trim().toLowerCase();

/**
 * ImportCalendarRsvps (spec 119 §9.6, DF-11) — Google → nós. Lê o `events.list` incremental da agenda e, para cada convidado que
 * é participante, aplica `accepted`/`declined` pelo MESMO `RespondToEnquadre` do app, SÓ quando o status do Google MUDOU em relação a
 * `calendar_rsvp_seen` (anti-eco). Primeira leitura (cursor NULL): linha de base; só vira resposta se ainda não há resposta.
 * Nunca loga e-mail, nome ou corpo do evento: só contagens.
 */
export class ImportCalendarRsvps {
  constructor(
    private readonly pool: Pool,
    private readonly gateway: ImportRsvpsGateway,
    private readonly channels = new CalendarWatchChannelRepository(),
    private readonly rsvps = new CalendarRsvpRepository(),
    private readonly respond = new RespondToEnquadre(pool),
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * UMA transação, UMA conexão: `pg_advisory_xact_lock` da agenda toma o lock e o Postgres o solta no COMMIT/ROLLBACK/queda
   * (molde `ProcessTalentumInboxUseCase`). Lock de sessão + `withActorContext` pegava outra conexão do mesmo pool com a primeira
   * presa: `DB_SYSTEM_POOL_MAX=5` e 5 leituras simultâneas travavam o pool até o timeout; e vazava se o `unlock` falhasse.
   * Custo aceito: a conexão fica aberta durante o `events.list` do Google (serializar a agenda inteira é o ponto do lock).
   */
  async execute(calendarId: string): Promise<ImportResult> {
    return withActorContext(this.pool, async (c) => {
      await this.rsvps.lockCalendar(c, calendarId);
      return this.run(c, calendarId);
    });
  }

  private async run(c: PoolClient, calendarId: string): Promise<ImportResult> {
    const channel = await this.channels.findLive(c, calendarId);
    if (!channel) return { channel: false, applied: 0, seenOnly: 0 };

    const full = () => this.gateway.listEvents({ calendarId, timeMin: new Date(this.now().getTime() - FIRST_READ_WINDOW_MS) });
    let page: CalendarEventsPage;
    if (!channel.sync_token) page = await full();
    else {
      try {
        page = await this.gateway.listEvents({ calendarId, syncToken: channel.sync_token });
      } catch (err) {
        if (!(err instanceof SyncTokenExpired)) throw err;
        await this.channels.setSyncToken(c, channel.channel_id, null);
        page = await full(); // 410: zera o cursor e completa
      }
    }

    const counts = { applied: 0, seenOnly: 0 };
    {
      const byEvent = new Map(page.events.map((e) => [e.id, e]));
      const rows = await this.rsvps.lockParticipantsByCalendarEvents(c, [...byEvent.keys()]);
      for (const row of rows) {
        const ev = byEvent.get(row.calendar_event_id)!;
        const me = norm(row.email);
        if (!me || me === norm(row.host_email)) continue;
        const status = ev.attendees.find((a) => norm(a.email) === me)?.responseStatus;
        if (!status || !KNOWN_STATUS.has(status) || status === row.calendar_rsvp_seen) continue; // ausente, desconhecido ou sem mudança
        const target = GOOGLE_TO_RESPONSE[status];
        const firstRead = row.calendar_rsvp_seen === null;
        const wants = target && ev.status !== 'cancelled' && (!firstRead || row.worker_response === null);
        const res = wants ? await this.respond.executeFromGoogle(c, row.worker_id, row.event_id, target) : null;
        await this.rsvps.setSeen(c, row.participant_id, status);
        if (res?.ok) counts.applied++;
        else counts.seenOnly++;
      }
      if (page.nextSyncToken) await this.channels.setSyncToken(c, channel.channel_id, page.nextSyncToken);
    }
    logger.info({ msg: 'enquadre.calendar_rsvp_import', applied: counts.applied, seenOnly: counts.seenOnly });
    return { channel: true, ...counts };
  }
}
