import { CALENDAR_SCOPE, getAccessToken } from './GoogleCalendarEventFinder';

/**
 * Spec 119 §9.6 / T151: Google Calendar push (events.watch, channels.stop) and the full listing from a point in time (events.list,
 * spec 140 DF-5) over the domain-wide delegation the WF already has (F38). Thin gateway: no business rule, no database.
 * NUNCA loga corpo, header nem e-mail (os convidados são dado pessoal).
 */

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const LIST_FIELDS = 'nextPageToken,items(id,status,attendeesOmitted,attendees(email,responseStatus))';
/** DF-6: limit of each call to Google — token acquisition, request and body together. */
const CALL_TIMEOUT_MS = 10_000;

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
  /** Google left guests out of `attendees`: the list is incomplete. */
  attendeesOmitted?: boolean;
}

export interface CalendarEventsPage {
  events: CalendarRsvpEvent[];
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
    const body = await this.call(
      'watch',
      `${CALENDAR_API}/calendars/${encodeURIComponent(input.calendarId)}/events/watch`,
      { method: 'POST', body: JSON.stringify({ id: input.channelId, type: 'web_hook', address: input.address, token: input.token }) },
      async (res) => {
        if (!res.ok) throw new GoogleCalendarApiError('watch', res.status);
        return (await res.json()) as { id?: string; resourceId?: string; expiration?: string | number };
      },
    );
    const expiration = new Date(Number(body.expiration));
    if (!body.id || !body.resourceId || Number.isNaN(expiration.getTime())) throw new GoogleCalendarApiError('watch', null);
    return { channelId: body.id, resourceId: body.resourceId, expiration };
  }

  /** Canal já vencido/desconhecido (404) conta como parado: o objetivo é "não há canal vivo". */
  async stop(input: { channelId: string; resourceId: string }): Promise<void> {
    await this.call(
      'stop',
      `${CALENDAR_API}/channels/stop`,
      { method: 'POST', body: JSON.stringify({ id: input.channelId, resourceId: input.resourceId }) },
      async (res) => {
        if (!res.ok && res.status !== 404) throw new GoogleCalendarApiError('stop', res.status);
      },
    );
  }

  /** Every event of the calendar that ends after `timeMin`, all pages. */
  async listEvents(input: { calendarId: string; timeMin: Date }): Promise<CalendarEventsPage> {
    const events: CalendarRsvpEvent[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const qs = new URLSearchParams({ fields: LIST_FIELDS, showDeleted: 'true', singleEvents: 'true', timeMin: input.timeMin.toISOString() });
      if (pageToken) qs.set('pageToken', pageToken);
      const body = await this.call(
        'list',
        `${CALENDAR_API}/calendars/${encodeURIComponent(input.calendarId)}/events?${qs}`,
        { method: 'GET' },
        async (res) => {
          if (!res.ok) throw new GoogleCalendarApiError('list', res.status);
          return (await res.json()) as {
            nextPageToken?: string;
            items?: Array<Partial<CalendarRsvpEvent>>;
          };
        },
      );
      for (const it of body.items ?? []) {
        if (it.id) events.push({ id: it.id, status: it.status, attendees: it.attendees ?? [], attendeesOmitted: it.attendeesOmitted });
      }
      pageToken = body.nextPageToken;
      if (pageToken) {
        if (seenPageTokens.has(pageToken)) throw new GoogleCalendarApiError('list:page-loop', null);
        seenPageTokens.add(pageToken);
      }
    } while (pageToken);
    return { events };
  }

  private async call<T>(
    operation: string,
    url: string,
    init: { method: string; body?: string },
    read: (res: Response) => Promise<T>,
  ): Promise<T> {
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new GoogleCalendarApiError(`${operation}:timeout`, null));
      }, CALL_TIMEOUT_MS);
    });
    const attempt = async () => {
      const token = await this.getToken();
      if (!token) throw new GoogleCalendarApiError(`${operation}:auth`, null);
      const res = await this.fetchImpl(url, {
        ...init,
        signal: abort.signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      return read(res);
    };
    try {
      return await Promise.race([attempt(), deadline]);
    } catch (err) {
      if (err instanceof GoogleCalendarApiError) throw err;
      throw new GoogleCalendarApiError(operation, null); // sem a mensagem crua: pode ecoar a URL ou o corpo
    } finally {
      clearTimeout(timer);
    }
  }
}
