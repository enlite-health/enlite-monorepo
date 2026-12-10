/**
 * Stub do motor e da nuvem para o processo do prescreening-service no e2e (spec 114, T033).
 * Uso: NODE_OPTIONS="--require <este arquivo>" node dist/src/main  (so no processo do servico, so no e2e local).
 *
 * Troca, SO neste processo:
 *  - `GoogleAuth.prototype.getAccessToken/getProjectId` (nunca chega ao metadata server);
 *  - `global.fetch` para hosts Google:
 *      aiplatform.googleapis.com -> resposta sintetica do generateContent no schema `{ intencion, reabrir, cumple, nota,
 *        motivo }`; a intencao sai da MENSAGEM (texto exato inventado, ver `verdictFor`); resposta comum -> ANSWER 'si' 8;
 *        marcadores de texto inventado: `[E2E-NO]` -> cumple 'no'; `[E2E-MODEL-DOWN]` -> HTTP 400;
 *      cloudkms.googleapis.com   -> chave publica ES256 (servico) e, no processo do backoffice-bff (o mesmo arquivo via
 *        `--require`), `GoogleAuth.request` de `asymmetricSign` (assina com a chave de `E2E_KMS_KEY_FILE`);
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
  // OIDC da SA do servico para o monolito (elegibilidade): token fixo inventado; a API do e2e o aceita por um preload proprio.
  lib.GoogleAuth.prototype.getIdTokenClient = async () => ({
    getRequestHeaders: async () => new Headers({ authorization: 'Bearer e2e-oidc-token' }),
  });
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

// Classificador falso e deterministico (spec 114, Emenda 3): a INTENCAO sai da mensagem da candidata (a parte do prompt
// depois de `<mensaje_candidata>`), por texto inventado que COMECA com a frase fixa (o que vem depois e livre: o e2e
// planta um sentinela no desvio); nunca ha chamada real ao modelo.
const OFF_TOPIC = 'Cuanto pagan?';
const NOT_UNDERSTOOD = 'No entendi';
const REPEAT = 'puedes repetir la primera pregunta?';
const CHANGE_PREVIOUS = 'quiero cambiar la respuesta de la primera';
const HINT = 'Cual la mejor respuesta?';
const DEVIATION = { cumple: 'no_se', nota: 0, motivo: 'no_responde' };

function messageOf(body) {
  try {
    const text = JSON.parse(body).contents[0].parts[0].text;
    const open = text.lastIndexOf('<mensaje_candidata>');
    const close = text.lastIndexOf('</mensaje_candidata>');
    return open < 0 || close < open ? '' : text.slice(open + '<mensaje_candidata>'.length, close).trim();
  } catch {
    return '';
  }
}

function verdictFor(message) {
  if (message.startsWith(OFF_TOPIC)) return { intencion: 'OFF_TOPIC', reabrir: 0, ...DEVIATION };
  if (message.startsWith(NOT_UNDERSTOOD)) return { intencion: 'NOT_UNDERSTOOD', reabrir: 0, ...DEVIATION };
  if (message.startsWith(REPEAT)) return { intencion: 'REPEAT', reabrir: 1, ...DEVIATION };
  if (message.startsWith(CHANGE_PREVIOUS)) return { intencion: 'CHANGE_PREVIOUS', reabrir: 1, ...DEVIATION };
  if (message.startsWith(HINT)) return { intencion: 'HINT', reabrir: 0, ...DEVIATION };
  const grade = message.includes('[E2E-NO]')
    ? { cumple: 'no', nota: 1, motivo: 'contradice' }
    : { cumple: 'si', nota: 8, motivo: 'cumple' };
  return { intencion: 'ANSWER', reabrir: 0, ...grade };
}

function gradeFor(init) {
  const body = typeof init?.body === 'string' ? init.body : '';
  const message = messageOf(body);
  if (message.includes('[E2E-MODEL-DOWN]')) return json(400, { error: { code: 400, status: 'INVALID_ARGUMENT' } });
  return json(200, { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(verdictFor(message)) }] } }] });
}

// KMS falso (so o e2e): a chave ES256 e um arquivo gerado na hora (`E2E_KMS_KEY_FILE`), nunca versionado.
// Assina (BFF: asymmetricSign, so o digest) e publica a chave (servico: publicKey). Sem a variavel: lanca.
const { createPublicKey } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const kmsKeyFile = () => {
  if (!process.env.E2E_KMS_KEY_FILE) throw new Error('[VERTEX-STUB] E2E_KMS_KEY_FILE ausente');
  return process.env.E2E_KMS_KEY_FILE;
};
// openssl assina o digest cru (o `crypto.sign` do node sempre refaz o hash); saida DER, como o KMS.
const kmsSign = (digestB64) =>
  execFileSync('openssl', ['pkeyutl', '-sign', '-inkey', kmsKeyFile()], { input: Buffer.from(digestB64, 'base64') }).toString('base64');
const kmsPublicKey = () => ({
  pem: createPublicKey(readFileSync(kmsKeyFile())).export({ type: 'spki', format: 'pem' }),
  algorithm: 'EC_SIGN_P256_SHA256',
});

try {
  const lib = require(require.resolve('google-auth-library', { paths: [process.cwd()] }));
  const realRequest = lib.GoogleAuth.prototype.request;
  lib.GoogleAuth.prototype.request = function (opts) {
    if (String(opts?.url).startsWith('https://cloudkms.googleapis.com/') && String(opts.url).endsWith(':asymmetricSign')) {
      return Promise.resolve({ data: { signature: kmsSign(opts.data.digest.sha256) } });
    }
    return realRequest.call(this, opts);
  };
} catch {
  // sem google-auth-library alcancavel: nada a patchar
}

global.fetch = async (input, init) => {
  const host = hostOf(input);
  if (host.endsWith('aiplatform.googleapis.com')) {
    nVertex += 1;
    console.log(`[VERTEX-STUB] intercepted #${nVertex}`);
    return gradeFor(init);
  }
  if (host === 'cloudkms.googleapis.com') return json(200, kmsPublicKey());
  if (host === 'cloudtasks.googleapis.com') return json(200, {});
  if (host === 'pubsub.googleapis.com') return json(503, { error: { code: 503, status: 'UNAVAILABLE' } });
  if (host.endsWith('googleapis.com') || host.endsWith('.google.com')) {
    throw new Error('[VERTEX-STUB] host Google nao previsto bloqueado');
  }
  return realFetch(input, init);
};
