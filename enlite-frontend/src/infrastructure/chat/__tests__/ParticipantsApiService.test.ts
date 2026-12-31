import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParticipantsApiService } from '../ParticipantsApiService';

vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: class {
    getIdToken = async () => 'token-1';
  },
}));

const answer = (status: number, body: unknown) => vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe('ParticipantsApiService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the conversation and the reference in the body, never in the URL', async () => {
    const roster = { patientId: null, participants: [] };
    const fetchMock = answer(200, { success: true, data: roster });
    vi.stubGlobal('fetch', fetchMock);
    await expect(new ParticipantsApiService().read('conv-1', 'ref-1')).resolves.toEqual(roster);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/admin\/chat\/participants$/);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer token-1');
    expect(JSON.parse(init.body)).toEqual({ conversationId: 'conv-1', ref: 'ref-1' });
  });

  it('fails with the code of a refusal', async () => {
    vi.stubGlobal('fetch', answer(403, { success: false, code: 'NOT_PARTICIPANT' }));
    await expect(new ParticipantsApiService().read('conv-1', 'ref-1')).rejects.toMatchObject({ code: 'NOT_PARTICIPANT' });
  });
});
