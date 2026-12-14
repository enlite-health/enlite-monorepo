/**
 * prescreening-eligibility-internal.e2e.test.ts (spec 114) — POST /api/internal/prescreening/eligibility com a app de pé.
 * A rota só abre para OIDC do Google de SA na allowlist `PRESCREENING_ALLOWED_SAS` — que o CI não consegue emitir —; aqui se prova
 * pela borda real que ela está montada e FECHADA para todo o resto (inclusive o X-Internal-Secret e o JWT de uma prestadora).
 * O caminho feliz e a igualdade com a rota pública: `prescreeningEligibilityInternalRoutes.test.ts`. Dados inventados. Roda no CI.
 */
import { createApiClient, getMockToken, waitForBackend } from './helpers';

const PATH = '/api/internal/prescreening/eligibility';
const BODY = { uid: 'uid-inventado-e2e', jobPostingId: '11111111-1111-4111-8111-111111111111' };

describe('POST /api/internal/prescreening/eligibility (fechada sem OIDC de SA permitida)', () => {
  const api = createApiClient();
  beforeAll(() => waitForBackend(api));

  it('sem credencial → 403', async () => {
    expect((await api.post(PATH, BODY)).status).toBe(403);
  });

  it('X-Internal-Secret sozinho → 403 (o segredo não abre esta rota)', async () => {
    const headers = { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' };
    expect((await api.post(PATH, BODY, { headers })).status).toBe(403);
  });

  it('JWT de prestadora → 403 (identidade de usuário não é de serviço)', async () => {
    const token = await getMockToken(api, { uid: BODY.uid, email: 'pe-int@e2e.test', role: 'worker' });
    expect((await api.post(PATH, BODY, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(403);
  });
});
