/**
 * Stub do motor e da nuvem para o processo do prescreening-service no e2e (spec 114, T033).
 * Uso: NODE_OPTIONS="--require <este arquivo>" node dist/src/main  (so no processo do servico, so no e2e local).
 *
 * Troca, SO neste processo:
 *  - `GoogleAuth.prototype.getAccessToken/getProjectId` (nunca chega ao metadata server);
 *  - `global.fetch` para hosts Google:
 *      aiplatform.googleapis.com -> resposta sintetica do generateContent (marcadores de texto inventado:
 *        `[E2E-NO]` -> cumple 'no'; `[E2E-MODEL-DOWN]` -> HTTP 400; sem marcador -> cumple 'si');
 *      cloudtasks.googleapis.com -> 200 (agendar a expiracao; nada e agendado de verdade);
 *      pubsub.googleapis.com     -> 503 (a fila nao existe aqui: a linha da outbox fica sem `published_at` e a ponte
 *        do e2e, `prescreening-outbox-bridge.ts`, entrega ao monolito; o servico trata a falha de publicacao em silencio);
 *      qualquer outro host *.googleapis.com / *.google.com -> lanca (rede de seguranca).
 *  - hosts que nao sao Google (monolito local, etc.) passam pelo fetch original.
 * NUNCA loga o conteudo recebido nem o marcador: so um contador por tipo.
 */
'use strict';

const realFetch = global.fetch;
let nVertex = 0;

try {
  const lib = require(require.resolve('google-auth-library', { paths: [process.cwd()] }));
  lib.GoogleAuth.prototype.getAccessToken = async () => 'e2e-stub-token';
  lib.GoogleAuth.prototype.getProjectId = async () => 'e2e-stub-project';
} catch {
  // sem google-auth-library alcancavel: o servico roda com GCP_AUTH=none e nao precisa do patch
}

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const hostOf = (input) => {
  try {
    return new URL(typeof input === 'string' ? input : input.url ?? String(input)).hostname;
  } catch {
    return '';
  }
};

function gradeFor(init) {
  const body = typeof init?.body === 'string' ? init.body : '';
  if (body.includes('[E2E-MODEL-DOWN]')) return json(400, { error: { code: 400, status: 'INVALID_ARGUMENT' } });
  const grade = body.includes('[E2E-NO]')
    ? { cumple: 'no', nota: 1, motivo: 'contradice' }
    : { cumple: 'si', nota: 8, motivo: 'cumple' };
  return json(200, { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(grade) }] } }] });
}

global.fetch = async (input, init) => {
  const host = hostOf(input);
  if (host.endsWith('aiplatform.googleapis.com')) {
    nVertex += 1;
    console.log(`[VERTEX-STUB] intercepted #${nVertex}`);
    return gradeFor(init);
  }
  if (host === 'cloudtasks.googleapis.com') return json(200, {});
  if (host === 'pubsub.googleapis.com') return json(503, { error: { code: 503, status: 'UNAVAILABLE' } });
  if (host.endsWith('googleapis.com') || host.endsWith('.google.com')) {
    throw new Error('[VERTEX-STUB] host Google nao previsto bloqueado');
  }
  return realFetch(input, init);
};
