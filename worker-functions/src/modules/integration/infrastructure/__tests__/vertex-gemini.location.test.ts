/**
 * PHI PR-A (T219, DF-14): `vertex-gemini` não tem região default — falha fechada sem `VERTEX_LOCATION`.
 * O valor de produção segue `global` (D921), declarado nos workflows; o código não o assume mais.
 * Nenhuma chamada real: `fetch` e `google-auth-library` são dublês.
 */

const mockFetch = jest.fn();
(global as any).fetch = mockFetch;

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getAccessToken: jest.fn().mockResolvedValue('test-access-token'),
    getProjectId: jest.fn().mockResolvedValue('test-project'),
  })),
}));

import { generateContentVertex } from '../vertex-gemini';

const ORIGINAL = process.env.VERTEX_LOCATION;

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve({}), text: () => Promise.resolve('') });
});

afterAll(() => {
  if (ORIGINAL === undefined) delete process.env.VERTEX_LOCATION;
  else process.env.VERTEX_LOCATION = ORIGINAL;
});

describe('vertex-gemini — VERTEX_LOCATION obrigatória', () => {
  it('env ausente → erro nomeando a variável, sem chamar o Vertex', async () => {
    delete process.env.VERTEX_LOCATION;
    await expect(generateContentVertex('gemini-2.5-pro', {}, 'T')).rejects.toThrow(/VERTEX_LOCATION/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('env vazia → mesmo erro', async () => {
    process.env.VERTEX_LOCATION = '';
    await expect(generateContentVertex('gemini-2.5-pro', {}, 'T')).rejects.toThrow(/VERTEX_LOCATION/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('global → host global; região → host regional (controle positivo)', async () => {
    process.env.VERTEX_LOCATION = 'global';
    await generateContentVertex('gemini-2.5-pro', {}, 'T');
    expect(String(mockFetch.mock.calls[0][0])).toContain('https://aiplatform.googleapis.com/v1/projects/');
    process.env.VERTEX_LOCATION = 'us-central1';
    await generateContentVertex('gemini-2.5-pro', {}, 'T');
    expect(String(mockFetch.mock.calls[1][0])).toContain('https://us-central1-aiplatform.googleapis.com/');
  });
});
