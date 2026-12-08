/**
 * vertex-gemini
 *
 * Calls the Vertex AI `generateContent` REST endpoint using Application
 * Default Credentials — the Cloud Run service account in prod, or
 * `gcloud auth application-default login` locally. No API key.
 *
 * Replaces the old `generativelanguage.googleapis.com?key=API_KEY` path:
 * the API key was a plaintext env var that could be (and was, 2026-06-09)
 * revoked server-side, taking down ALL AI generation with an opaque
 * "API Key not found" 400. ADC tokens auto-refresh and carry no secret in
 * the deployment, so there is nothing to rotate or leak.
 *
 * Reuses `fetchGeminiWithRetry` so the request body, retry/backoff and
 * error-message format stay identical to the previous path — callers and
 * their JSON parsing are unchanged.
 */

import { GoogleAuth } from 'google-auth-library';
import { fetchGeminiWithRetry, type GeminiFetchOptions } from './gemini-fetch';
import { emitAiUsage, withAiLabels } from './ai-usage';

const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

// Sem default (PHI PR-A, DF-14): a região é decisão declarada no deploy (`VERTEX_LOCATION` nos workflows;
// hoje `global`, D921), nunca assumida pelo código. Ausente = falha fechada.
function location(): string {
  const loc = process.env.VERTEX_LOCATION;
  if (!loc) throw new Error('Vertex AI: VERTEX_LOCATION is required (no default region)');
  return loc;
}

let authClient: GoogleAuth | undefined;
let projectIdCache: string | undefined;

function getAuth(): GoogleAuth {
  if (!authClient) {
    authClient = new GoogleAuth({ scopes: CLOUD_PLATFORM_SCOPE });
  }
  return authClient;
}

function vertexHost(loc: string): string {
  return loc === 'global'
    ? 'aiplatform.googleapis.com'
    : `${loc}-aiplatform.googleapis.com`;
}

/** Falha de CREDENCIAL (ADC/token), distinta de Vertex fora do ar. Só lançada quando o chamador passa `opts`. Mensagem fixa. */
export class VertexAuthError extends Error {
  constructor() {
    super('Vertex AI: ADC credential failure');
    this.name = 'VertexAuthError';
  }
}

/**
 * POSTs `body` to the Vertex `generateContent` endpoint for `model`,
 * authenticating via ADC. Returns the raw Response (caller reads `.json()`).
 *
 * @param model  Publisher model id, e.g. `gemini-2.5-pro`.
 * @param body   The generateContent request body (systemInstruction,
 *               contents, generationConfig). Identical to the old payload.
 * @param logTag Short tag prefixed to log lines (e.g. 'TalentumDesc').
 * @throws On non-transient HTTP errors / exhausted retries (via
 *         fetchGeminiWithRetry) or when no ADC token can be resolved.
 */
export async function generateContentVertex(
  model: string,
  body: Record<string, unknown>,
  logTag: string,
  opts?: GeminiFetchOptions,
): Promise<Response> {
  const loc = location();
  const auth = getAuth();
  let token: string | null | undefined;
  try {
    if (!projectIdCache) {
      projectIdCache =
        process.env.GOOGLE_CLOUD_PROJECT ??
        process.env.GCP_PROJECT_ID ??
        (await auth.getProjectId());
    }
    token = await auth.getAccessToken();
  } catch (err) {
    if (opts) throw new VertexAuthError(); // opt-in: classificável, sem a mensagem do Google
    throw err;
  }
  if (!token) {
    if (opts) throw new VertexAuthError();
    throw new Error('Vertex AI: could not obtain an ADC access token');
  }

  const url =
    `https://${vertexHost(loc)}/v1/projects/${projectIdCache}` +
    `/locations/${loc}/publishers/google/models/${model}:generateContent`;

  // Spec 082 (DF-10): `labels` (service/setor/funcao) na requisição + uma linha `ai_usage` (sem texto) após a resposta.
  const res = await fetchGeminiWithRetry(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(withAiLabels(body, logTag)),
    },
    logTag,
    opts,
  );
  await emitAiUsage(res, model, logTag);
  return res;
}
