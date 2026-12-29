/**
 * AdmissionCalendarService.enquadre.test.ts — o CORPO do evento do enquadre (spec 052, Fase 2, T-29) e a troca de convidados.
 * Arquivo novo ao lado do `.io.test.ts` (que prova o corpo da admissão e não é editado). `fetch` interceptado: nada sai da máquina.
 */

jest.mock('../GoogleCalendarEventFinder', () => ({
  getAccessToken: jest.fn(async () => 'fake-token'),
}));

import { getAccessToken } from '../GoogleCalendarEventFinder';
import { AdmissionCalendarService, AR_ZONE } from '../AdmissionCalendarService';

const CAL_ENC = 'enquadre-ar@group.calendar.google.com';
const IMPERSONATE = 'enlite@enlite.health';
const HOST = 'entrevistadora@enlite.health';

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
}

function lastCall(): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const calls = (global.fetch as jest.Mock).mock.calls;
  const [url, init] = calls[calls.length - 1] as [string, RequestInit];
  return { url, init, body: init?.body ? JSON.parse(init.body as string) : {} };
}

describe('AdmissionCalendarService — evento do enquadre', () => {
  let service: AdmissionCalendarService;
  const baseParams = {
    calendarId: CAL_ENC,
    impersonateEmail: IMPERSONATE,
    summary: 'Encuadre terapéutico — Caso 1234 · ENC-ABC234',
    startISO: '2026-10-20T10:00:00-03:00',
    endISO: '2026-10-20T11:00:00-03:00',
    timezone: AR_ZONE,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (getAccessToken as jest.Mock).mockResolvedValue('fake-token');
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ id: 'evt-1', hangoutLink: 'https://meet.google.com/abc-defg-hij' }));
    service = new AdmissionCalendarService({ NODE_ENV: 'production' });
  });

  describe('createEventWithMeet com os campos do enquadre', () => {
    it('manda os três `false`, entrevistadora + N convidados sem duplicata (sem diferenciar maiúsculas) e sendUpdates=all', async () => {
      await service.createEventWithMeet({
        ...baseParams,
        coHostEmail: HOST,
        extraAttendeeEmails: ['prestador1@example.test', 'Prestador1@Example.test', HOST.toUpperCase(), 'prestador2@example.test'],
        guestsCanModify: false,
        guestsCanSeeOtherGuests: false,
        guestsCanInviteOthers: false,
      });
      const { url, init, body } = lastCall();
      expect(body.guestsCanModify).toBe(false);
      expect(body.guestsCanSeeOtherGuests).toBe(false);
      expect(body.guestsCanInviteOthers).toBe(false);
      expect(body.attendees).toEqual([{ email: HOST }, { email: 'prestador1@example.test' }, { email: 'prestador2@example.test' }]);
      expect(url).toContain('sendUpdates=all');
      expect(url).toContain('conferenceDataVersion=1');
      expect(init.method).toBe('POST');
    });

    it('spec 113 (S1): sem prestador, a entrevistadora é o ÚNICO convidado e o Meet continua pedido', async () => {
      const out = await service.createEventWithMeet({ ...baseParams, coHostEmail: HOST, extraAttendeeEmails: [] });
      const { url, body } = lastCall();
      expect(body.attendees).toEqual([{ email: HOST }]);
      expect((body.conferenceData as { createRequest: { conferenceSolutionKey: { type: string } } }).createRequest.conferenceSolutionKey.type).toBe('hangoutsMeet');
      expect(url).toContain('conferenceDataVersion=1');
      expect(out.meetLink).toBe('https://meet.google.com/abc-defg-hij');
    });

    it('os extras entram DEPOIS de coHostEmail e patientEmail', async () => {
      await service.createEventWithMeet({ ...baseParams, coHostEmail: HOST, patientEmail: 'p@example.test', extraAttendeeEmails: ['x@example.test'] });
      expect(lastCall().body.attendees).toEqual([{ email: HOST }, { email: 'p@example.test' }, { email: 'x@example.test' }]);
    });
  });

  describe('sem os campos novos o evento é exatamente o de sempre (admissão intocada)', () => {
    it('corpo completo e URL idênticos aos de hoje', async () => {
      await service.createEventWithMeet({ ...baseParams, description: 'Entrevista de admisión Enlite (AR).', coHostEmail: HOST, patientEmail: 'p@example.test', eventId: 'abcde12345' });
      const { url, body } = lastCall();
      expect(body).toEqual({
        id: 'abcde12345',
        summary: baseParams.summary,
        description: 'Entrevista de admisión Enlite (AR).',
        start: { dateTime: baseParams.startISO, timeZone: AR_ZONE },
        end: { dateTime: baseParams.endISO, timeZone: AR_ZONE },
        attendees: [{ email: HOST }, { email: 'p@example.test' }],
        guestsCanModify: true,
        conferenceData: { createRequest: { requestId: expect.any(String), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
      });
      expect(url).toBe(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CAL_ENC)}/events?conferenceDataVersion=1&sendUpdates=all`,
      );
    });
  });

  describe('setEventAttendees', () => {
    const EVENT_URL = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CAL_ENC)}/events/evt-1`;
    const STAY = { email: 'Stay@example.test', responseStatus: 'needsAction', comment: 'note', unknownField: { x: 1 } };
    const LEAVE = { email: 'leave@example.test', responseStatus: 'accepted' };
    const DESIRED = ['stay@example.test', 'new@example.test'];

    interface Call { method: string; url: string; headers: Record<string, string>; body?: { attendees: unknown[] }; signal?: AbortSignal | null }
    let google: { version: number; attendees: Array<Record<string, unknown>>; extra: Record<string, unknown> };
    let calls: Call[];
    /** Runs right after a read is served: what another actor does between our GET and our PATCH. */
    let afterRead: () => void;

    const of = (method: string): Call[] => calls.filter((c) => c.method === method);
    const set = () => service.setEventAttendees(CAL_ENC, 'evt-1', IMPERSONATE, DESIRED);

    beforeEach(() => {
      google = { version: 1, attendees: [{ ...STAY }, { ...LEAVE }], extra: {} };
      calls = [];
      afterRead = () => undefined;
      global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
        if (init.signal?.aborted) throw init.signal.reason;
        const call: Call = {
          method: init.method ?? 'GET', url, headers: init.headers as Record<string, string>, signal: init.signal,
          body: init.body ? JSON.parse(init.body as string) : undefined,
        };
        calls.push(call);
        if (call.method === 'GET') {
          const read = jsonResponse({ etag: `"v${google.version}"`, status: 'confirmed', attendees: structuredClone(google.attendees), ...google.extra });
          afterRead();
          return read;
        }
        // Like Google: a stale If-Match is refused; no If-Match overwrites whatever is there.
        const ifMatch = call.headers['If-Match'];
        if (ifMatch && ifMatch !== `"v${google.version}"`) return jsonResponse({}, false, 412);
        google.attendees = call.body!.attendees as Array<Record<string, unknown>>;
        google.version += 1;
        return jsonResponse({});
      }) as unknown as typeof fetch;
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it('CA-1: who stays keeps the whole record, who enters has no response, who leaves is gone', async () => {
      await set();
      const [patch] = of('PATCH');
      expect(patch.url).toBe(`${EVENT_URL}?sendUpdates=all`);
      expect(patch.headers.Authorization).toBe('Bearer fake-token');
      expect(patch.headers['If-Match']).toBe('"v1"');
      expect(patch.body).toEqual({ attendees: [STAY, { email: 'new@example.test' }] });
      expect(of('GET')[0].url).toBe(`${EVENT_URL}?fields=etag,status,attendees,attendeesOmitted`);
    });

    it('CA-2: a response that arrives between the read and the write is preserved', async () => {
      afterRead = () => {
        if (of('GET').length > 1) return;
        google.attendees[0].responseStatus = 'accepted';
        google.version += 1;
      };
      await set();
      expect(of('GET')).toHaveLength(2);
      expect(of('PATCH').map((c) => c.headers['If-Match'])).toEqual(['"v1"', '"v2"']);
      expect(google.attendees).toEqual([{ ...STAY, responseStatus: 'accepted' }, { email: 'new@example.test' }]);
    });

    it('CA-4: same list → no write', async () => {
      google.attendees = [{ email: 'new@example.test' }, { ...STAY }];
      await set();
      expect(of('GET')).toHaveLength(1);
      expect(of('PATCH')).toHaveLength(0);
    });

    it('three conflicts → plain error after 3 reads and 3 writes', async () => {
      afterRead = () => { google.version += 1; };
      const err = await set().catch((e: Error) => e);
      expect((err as Error).message).toMatch(/setEventAttendees 412/);
      expect((err as { code?: string }).code).toBeUndefined();
      expect(of('GET')).toHaveLength(3);
      expect(of('PATCH')).toHaveLength(3);
    });

    it.each([
      ['attendeesOmitted', { attendeesOmitted: true }],
      ['no etag', { etag: undefined }],
    ])('incomplete read (%s) → error and nothing written', async (_name, extra) => {
      google.extra = extra;
      await expect(set()).rejects.toThrow(/incomplete/);
      expect(of('PATCH')).toHaveLength(0);
    });

    it('cancelled event → EVENT_NOT_FOUND and nothing written', async () => {
      google.extra = { status: 'cancelled' };
      await expect(set()).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
      expect(of('PATCH')).toHaveLength(0);
    });

    it.each(['GET', 'PATCH'])('404 on %s → EVENT_NOT_FOUND; 500 → error with the status and without Google body', async (method) => {
      const fake = global.fetch as jest.Mock;
      const fail = (status: number) => jest.fn(async (url: string, init: RequestInit = {}) =>
        (init.method ?? 'GET') === method ? jsonResponse({ error: 'guest@example.test' }, false, status) : fake(url, init));
      global.fetch = fail(404) as unknown as typeof fetch;
      await expect(set()).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
      global.fetch = fail(500) as unknown as typeof fetch;
      const err = (await set().catch((e: Error) => e)) as Error;
      expect(err.message).toMatch(/setEventAttendees 500/);
      expect(err.message).not.toContain('@example.test');
    });

    it('no DWD token → explicit error without the e-mail', async () => {
      (getAccessToken as jest.Mock).mockResolvedValue(null);
      const err = (await set().catch((e: Error) => e)) as Error;
      expect(err.message).toMatch(/no DWD token/);
      expect(err.message).not.toContain('@enlite');
      expect(calls).toHaveLength(0);
    });

    it('the token request is limited to 10 s', async () => {
      jest.useFakeTimers();
      (getAccessToken as jest.Mock).mockReturnValue(new Promise(() => undefined));
      let failure: Error | undefined;
      const done = set().catch((e: Error) => { failure = e; });
      await jest.advanceTimersByTimeAsync(9_999);
      expect(failure).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      await done;
      expect(failure?.message).toMatch(/DWD token passou de 10000 ms/);
      expect(calls).toHaveLength(0);
    });

    it('every fetch carries a 10 s abort signal, and the token timer is cleared', async () => {
      jest.useFakeTimers();
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      await set();
      expect(timeout.mock.calls).toEqual([[10_000], [10_000]]);
      expect(calls.map((c) => c.signal)).toEqual(timeout.mock.results.map((r) => r.value));
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
