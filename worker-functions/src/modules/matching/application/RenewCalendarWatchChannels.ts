import { createHash, randomBytes, randomUUID } from 'crypto';
import type { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { logger } from '@shared/logging';
import { CalendarWatchChannelRepository } from '../infrastructure/CalendarWatchChannelRepository';
import type { WatchChannel } from '../infrastructure/GoogleCalendarWatchGateway';
import type { ImportResult } from './ImportCalendarRsvps';
import type { ReconcileResult } from './ReconcileEnquadreGuests';

/** Renova o canal que vence em menos que isto (o Google dá ~7 dias; o job roda de hora em hora). */
export const RENEW_MARGIN_MS = 48 * 3_600_000;

export interface WatchGateway {
  watch(input: { calendarId: string; channelId: string; token: string; address: string }): Promise<WatchChannel>;
  stop(input: { channelId: string; resourceId: string }): Promise<void>;
}

export interface RenewResult {
  created: number;
  renewed: number;
  stopped: number;
  imported: number;
  /** Spec 140 DF-11: events whose guest list was rewritten / left alone. */
  corrected: number;
  skipped: number;
  errors: number;
}

/** Agendas com evento `open` e `starts_at > now()`: o canal só vale a pena enquanto há convocação por vir. */
export async function calendarsWithOpenEvents(pool: Pool, now: Date, calendarIdByCountry: Record<string, string>): Promise<Set<string>> {
  const countries = Object.keys(calendarIdByCountry);
  if (countries.length === 0) return new Set();
  const { rows } = await withActorContext(pool, (c) =>
    c.query<{ country: string }>(
      `SELECT DISTINCT country FROM enquadre_events WHERE status = 'open' AND starts_at > $1 AND country = ANY($2::text[])`,
      [now, countries],
    ),
  );
  return new Set(rows.map((r) => calendarIdByCountry[r.country]));
}

/**
 * RenewCalendarWatchChannels (spec 119 §9.6) — job de hora em hora. Só mexe nas agendas configuradas (`calendarIdByCountry`):
 * cria canal onde há evento `open` futuro e não há canal vivo; renova o que vence em < 48 h; para o de agenda sem evento `open`.
 * Spec 140 DF-7: onde há evento `open`, a leitura completa roda ANTES do canal (recupera push perdido) e a falha de um passo não
 * impede o outro. DF-11: depois da leitura, a correção dos convidados é um terceiro passo, independente dos outros dois. Ordem Google → banco: falha no Google deixa o estado anterior intacto e a próxima hora tenta de novo. Uma
 * agenda com erro não trava as outras. Configuração ausente (URL do webhook ou agenda) conta em `errors`. Nunca loga e-mail nem token.
 */
export class RenewCalendarWatchChannels {
  constructor(
    private readonly pool: Pool,
    private readonly gateway: WatchGateway,
    private readonly importer: { execute(calendarId: string): Promise<ImportResult> },
    private readonly deps: {
      calendarIdByCountry: Record<string, string>;
      reconciler: { execute(calendarId: string): Promise<ReconcileResult> };
      /** Absent: the import still runs, no channel is created and the run counts one error. */
      webhookUrl: string | undefined;
      openCalendars?: (now: Date) => Promise<Set<string>>;
      channels?: CalendarWatchChannelRepository;
      now?: () => Date;
    },
  ) {}

  async execute(): Promise<RenewResult> {
    const out: RenewResult = { created: 0, renewed: 0, stopped: 0, imported: 0, corrected: 0, skipped: 0, errors: 0 };
    const now = (this.deps.now ?? (() => new Date()))();
    const calendarIds = new Set(Object.values(this.deps.calendarIdByCountry));
    if (!this.deps.webhookUrl || calendarIds.size === 0) {
      out.errors++;
      logger.error({ webhookUrl: Boolean(this.deps.webhookUrl), calendars: calendarIds.size }, 'enquadre.calendar_watch_job_not_configured');
    }
    const open = await (this.deps.openCalendars ?? ((n) => calendarsWithOpenEvents(this.pool, n, this.deps.calendarIdByCountry)))(now);

    for (const calendarId of calendarIds) {
      const isOpen = open.has(calendarId);
      if (isOpen) {
        await this.step(out, async () => {
          await this.importer.execute(calendarId);
          out.imported++;
        });
        await this.step(out, async () => {
          const { corrected, skipped, failed } = await this.deps.reconciler.execute(calendarId);
          out.corrected += corrected;
          out.skipped += skipped;
          out.errors += failed;
        });
      }
      await this.step(out, () => this.maintainChannel(calendarId, isOpen, now, out));
    }
    logger.info({ ...out }, 'enquadre.calendar_watch_job');
    return out;
  }

  private async step(out: RenewResult, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      out.errors++;
      logger.error({ errorName: err instanceof Error ? err.name : 'unknown' }, 'enquadre.calendar_watch_job_failed');
    }
  }

  private async maintainChannel(calendarId: string, isOpen: boolean, now: Date, out: RenewResult): Promise<void> {
    const channels = this.deps.channels ?? new CalendarWatchChannelRepository();
    const live = await withActorContext(this.pool, (c) => channels.findLive(c, calendarId));
    if (!isOpen) {
      if (live) {
        await this.gateway.stop({ channelId: live.channel_id, resourceId: live.resource_id });
        await withActorContext(this.pool, (c) => channels.stop(c, live.channel_id));
        out.stopped++;
      }
      return;
    }
    const { webhookUrl } = this.deps;
    if (!webhookUrl) return;
    if (live && live.expires_at.getTime() - now.getTime() >= RENEW_MARGIN_MS) return;
    const token = randomBytes(32).toString('hex'); // só o Google o recebe; o banco guarda o hash
    const w = await this.gateway.watch({ calendarId, channelId: randomUUID(), token, address: webhookUrl });
    const { stopped } = await withActorContext(this.pool, (c) =>
      channels.replace(c, {
        calendarId,
        channelId: w.channelId,
        resourceId: w.resourceId,
        tokenSha256: createHash('sha256').update(token).digest('hex'),
        expiresAt: w.expiration,
      }),
    );
    if (stopped) {
      // best-effort: o canal velho já está encerrado no banco; se o Google falhar, ele expira sozinho
      await this.gateway.stop({ channelId: stopped.channel_id, resourceId: stopped.resource_id }).catch(() => out.errors++);
      out.renewed++;
    } else out.created++;
  }
}
