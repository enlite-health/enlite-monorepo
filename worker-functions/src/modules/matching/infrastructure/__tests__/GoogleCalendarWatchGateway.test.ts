/** Spec 119 T151: HTTP falso, nunca chama o Google. Sem e-mail real: só placeholders. */
import {
  GoogleCalendarWatchGateway,
  SyncTokenExpired,
  GoogleCalendarApiError,
} from '../GoogleCalendarWatchGateway';

type Call = { url: string; init: { method: string; body?: string; headers: Record<string, string> } };

function makeGateway(responses: Array<{ status: number; body?: unknown }>, token: string | null = 'tok') {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: Call['init']) => {
    calls.push({ url, init });
    const r = responses.shift()!;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body } as Response;
  }) as unknown as typeof fetch;
  return { gw: new GoogleCalendarWatchGateway({ getToken: async () => token, fetchImpl }), calls };
}

describe('GoogleCalendarWatchGateway', () => {
  it('watch devolve id/resourceId/expiration e manda token e address no corpo', async () => {
    const { gw, calls } = makeGateway([{ status: 200, body: { id: 'ch1', resourceId: 'res1', expiration: '1800000000000' } }]);
    const out = await gw.watch({ calendarId: 'cal@x', channelId: 'ch1', token: 'secret', address: 'https://wh.test/hook' });
    expect(out).toEqual({ channelId: 'ch1', resourceId: 'res1', expiration: new Date(1800000000000) });
    expect(calls[0].url).toContain('/calendars/cal%40x/events/watch');
    expect(JSON.parse(calls[0].init.body!)).toEqual({ id: 'ch1', type: 'web_hook', address: 'https://wh.test/hook', token: 'secret' });
    expect(calls[0].init.headers.Authorization).toBe('Bearer tok');
  });

  it('watch sem resourceId na resposta falha', async () => {
    const { gw } = makeGateway([{ status: 200, body: { id: 'ch1', expiration: '1' } }]);
    await expect(gw.watch({ calendarId: 'c', channelId: 'ch1', token: 't', address: 'a' })).rejects.toBeInstanceOf(GoogleCalendarApiError);
  });

  it('stop: 200 e 404 passam; 500 falha', async () => {
    const ok = makeGateway([{ status: 204 }, { status: 404 }]);
    await expect(ok.gw.stop({ channelId: 'a', resourceId: 'b' })).resolves.toBeUndefined();
    await expect(ok.gw.stop({ channelId: 'a', resourceId: 'b' })).resolves.toBeUndefined();
    const bad = makeGateway([{ status: 500 }]);
    await expect(bad.gw.stop({ channelId: 'a', resourceId: 'b' })).rejects.toBeInstanceOf(GoogleCalendarApiError);
  });

  it('listEvents: leitura completa usa timeMin + fields e junta as páginas; devolve nextSyncToken', async () => {
    const { gw, calls } = makeGateway([
      { status: 200, body: { nextPageToken: 'p2', items: [{ id: 'e1', status: 'confirmed', attendees: [{ email: 'a@x', responseStatus: 'accepted' }] }] } },
      { status: 200, body: { nextSyncToken: 'S1', items: [{ id: 'e2', status: 'cancelled' }] } },
    ]);
    const out = await gw.listEvents({ calendarId: 'c', timeMin: new Date('2026-12-12T00:00:00Z') });
    expect(out.nextSyncToken).toBe('S1');
    expect(out.events.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(out.events[1].attendees).toEqual([]);
    const u1 = new URL(calls[0].url);
    expect(u1.searchParams.get('timeMin')).toBe('2026-12-12T00:00:00.000Z');
    expect(u1.searchParams.get('fields')).toContain('attendees(email,responseStatus)');
    expect(new URL(calls[1].url).searchParams.get('pageToken')).toBe('p2');
  });

  it('listEvents com syncToken não manda timeMin', async () => {
    const { gw, calls } = makeGateway([{ status: 200, body: { nextSyncToken: 'S2', items: [] } }]);
    await gw.listEvents({ calendarId: 'c', syncToken: 'S1', timeMin: new Date() });
    const u = new URL(calls[0].url);
    expect(u.searchParams.get('syncToken')).toBe('S1');
    expect(u.searchParams.has('timeMin')).toBe(false);
  });

  it('410 vira SyncTokenExpired (não erro genérico)', async () => {
    const { gw } = makeGateway([{ status: 410 }]);
    await expect(gw.listEvents({ calendarId: 'c', syncToken: 'old' })).rejects.toBeInstanceOf(SyncTokenExpired);
  });

  it('outros erros viram GoogleCalendarApiError sem corpo; sem token falha antes do HTTP', async () => {
    const { gw } = makeGateway([{ status: 500 }]);
    await expect(gw.listEvents({ calendarId: 'c' })).rejects.toThrow('google calendar list failed (500)');
    const none = makeGateway([], null);
    await expect(none.gw.listEvents({ calendarId: 'c' })).rejects.toBeInstanceOf(GoogleCalendarApiError);
    expect(none.calls).toHaveLength(0);
  });
});
