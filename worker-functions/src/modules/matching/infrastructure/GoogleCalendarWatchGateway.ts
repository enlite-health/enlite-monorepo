import { CALENDAR_SCOPE, getAccessToken } from './GoogleCalendarEventFinder';

/**
 * Spec 119 §9.6 / T151: push do Google Calendar (events.watch, channels.stop) e leitura incremental (events.list +
 * syncToken) sobre a delegação de domínio que o WF já tem (F38). Gateway fino: sem regra de negócio, sem banco.
 * NUNCA loga corpo, header nem e-mail (os convidados são dado pessoal).
 */

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const LIST_FIELDS = 'nextPageToken,nextSyncToken,items(id,status,attendees(email,responseStatus))';

export class SyncTokenExpired extends Error {
  constructor() {
    super('calendar sync token expired (410)');
    this.name = 'SyncTokenExpired';
  }
}

export class GoogleCalendarApiError extends Error {
  constructor(readonly operation: string, readonly status: number | null) {
    super(`google calendar ${operation} failed${status ? ` (${status})` : ''}`);
    this.name = 'GoogleCalendarApiError';
  }
}

export interface WatchChannel {
  channelId: string;
  resourceId: string;
  expiration: Date;
}

export interface CalendarRsvpEvent {
  id: string;
  status?: string;
  attendees: Array<{ email?: string; responseStatus?: string }>;
}

export interface CalendarEventsPage {
  events: CalendarRsvpEvent[];
  nextSyncToken: string | null;
}

export interface GoogleCalendarWatchGatewayDeps {
  getToken?: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

export class GoogleCalendarWatchGateway {
  private readonly getToken: () => Promise<string | null>;
  private readonly fetchImpl: typeof fetch;

  constructor(deps: GoogleCalendarWatchGatewayDeps = {}) {
    this.getToken =
      deps.getToken ??
      (() => {
        const subject = process.env.ADMISSION_IMPERSONATE_EMAIL || 'enlite@enlite.health';
        return getAccessToken(subject, subject, CALENDAR_SCOPE);
      });
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  /** `address` é a URL pública do webhook (vem de variável de ambiente, não do código). `token` vai só ao Google. */
  async watch(input: { calendarId: string; channelId: string; token: string; address: string }): Promise<WatchChannel> {
    const res = await this.call('watch', `${CALENDAR_API}/calendars/${encodeURIComponent(input.calendarId)}/events/watch`, {
      method: 'POST',
      body: JSON.stringify({ id: input.channelId, type: 'web_hook', address: input.address, token: input.token }),
    });
    if (!res.ok) throw new GoogleCalendarApiError('watch', res.status);
    const body = (await res.json()) as { id?: string; resourceId?: string; expiration?: string | number };
    const expiration = new Date(Number(body.expiration));
    if (!body.id || !body.resourceId || Number.isNaN(expiration.getTime())) throw new GoogleCalendarApiError('watch', null);
    return { channelId: body.id, resourceId: body.resourceId, expiration };
  }

  /** Canal já vencido/desconhecido (404) conta como parado: o objetivo é "não há canal vivo". */
  async stop(input: { channelId: string; resourceId: string }): Promise<void> {
    const res = await this.call('stop', `${CALENDAR_API}/channels/stop`, {
      method: 'POST',
      body: JSON.stringify({ id: input.channelId, resourceId: input.resourceId }),
    });
    if (!res.ok && res.status !== 404) throw new GoogleCalendarApiError('stop', res.status);
  }

  /**
   * Com `syncToken` NÃO se manda `timeMin` (o Google rejeita a mistura; o token já herda os filtros da leitura completa).
   * 410 → `SyncTokenExpired`: o chamador zera o token e refaz a leitura completa.
   */
  async listEvents(input: { calendarId: string; syncToken?: string | null; timeMin?: Date }): Promise<CalendarEventsPage> {
    const events: CalendarRsvpEvent[] = [];
    let pageToken: string | undefined;
    let nextSyncToken: string | null = null;
    do {
      const qs = new URLSearchParams({ fields: LIST_FIELDS, showDeleted: 'true', singleEvents: 'true' });
      if (input.syncToken) qs.set('syncToken', input.syncToken);
      else if (input.timeMin) qs.set('timeMin', input.timeMin.toISOString());
      if (pageToken) qs.set('pageToken', pageToken);
      const res = await this.call('list', `${CALENDAR_API}/calendars/${encodeURIComponent(input.calendarId)}/events?${qs}`, {
        method: 'GET',
      });
      if (res.status === 410) throw new SyncTokenExpired();
      if (!res.ok) throw new GoogleCalendarApiError('list', res.status);
      const body = (await res.json()) as {
        nextPageToken?: string;
        nextSyncToken?: string;
        items?: Array<{ id?: string; status?: string; attendees?: CalendarRsvpEvent['attendees'] }>;
      };
      for (const it of body.items ?? []) {
        if (it.id) events.push({ id: it.id, status: it.status, attendees: it.attendees ?? [] });
      }
      pageToken = body.nextPageToken;
      nextSyncToken = body.nextSyncToken ?? nextSyncToken;
    } while (pageToken);
    return { events, nextSyncToken };
  }

  private async call(operation: string, url: string, init: { method: string; body?: string }): Promise<Response> {
    const token = await this.getToken();
    if (!token) throw new GoogleCalendarApiError(`${operation}:auth`, null);
    try {
      return await this.fetchImpl(url, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
    } catch {
      throw new GoogleCalendarApiError(operation, null); // sem a mensagem crua: pode ecoar a URL
    }
  }
}
