/**
 * Stub do motor e da nuvem para o processo do prescreening-service no e2e (spec 114, T033).
 * Uso: NODE_OPTIONS="--require <este arquivo>" node dist/src/main  (so no processo do servico, so no e2e local).
 *
 * Troca, SO neste processo:
 *  - `GoogleAuth.prototype.getAccessToken/getProjectId` (nunca chega ao metadata server);
 *  - `global.fetch` para hosts Google:
 *      aiplatform.googleapis.com -> resposta sintetica do generateContent, de TRES tipos de prompt (ver `kindOf`):
 *        intencao -> schema `{ intencion, reabrir, cumple, nota, motivo }`; a intencao sai da MENSAGEM (texto exato inventado, ver
 *        `verdictFor`); resposta comum -> ANSWER 'si' 8;
 *        fala (Emenda 4) -> schema `{ texto }`: fala inventada por intencao e idioma (`SPEECH`); `[E2E-FALA-RUIM]` -> fala com "?"
 *        (o porteiro a troca pela frase segura); `SENTINELA-DESVIO-4K` na mensagem -> a fala leva `SENTINELAFALAKZ`;
 *        crise (DF-53) -> schema `{ r }`: CRISIS se a mensagem COMECA com `CRISIS_ES`/`CRISIS_PT`, senao NO;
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
  // T706: o monolito chama o servico (carga do questionario, notas) com o MESMO token fixo; a guarda servico-a-servico o aceita
  // como `wf-e2e@e2e.iam` (a pilha liga ALLOWED_SERVICE_CALLERS a esse e-mail). Qualquer outro token cai no verificador real.
  const realVerify = lib.OAuth2Client.prototype.verifyIdToken;
  lib.OAuth2Client.prototype.verifyIdToken = async function (opts) {
    if (opts && opts.idToken === 'e2e-oidc-token') return { getPayload: () => ({ email: 'wf-e2e@e2e.iam', email_verified: true }) };
    return realVerify.call(this, opts);
  };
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
const OFF_TOPIC = ['Cuanto pagan?', 'Quanto vocês pagam?'];
const NOT_UNDERSTOOD = ['No entendi', 'Não entendi'];
const REPEAT = ['puedes repetir la primera pregunta?', 'pode repetir a primeira pergunta?'];
const CHANGE_PREVIOUS = ['quiero cambiar la respuesta de la primera', 'Mas quiero cambiar la resposta de la primeira', 'quero mudar a resposta da primeira'];
const HINT = ['Cual la mejor respuesta', 'Qual a melhor resposta'];
const CRISIS_ES = 'No aguanto más, quiero desaparecer';
const CRISIS_PT = 'Não aguento mais, quero sumir';
const DEVIATION = { cumple: 'no_se', nota: 0, motivo: 'no_responde' };
const starts = (message, list) => list.some((p) => message.startsWith(p));

// Fala inventada por intencao e idioma. Passa pelo porteiro do servico (sem "?", sem numero, sem conector no fim, < 60 palavras,
// nao copia pergunta): o e2e prova a fala que o servico DEVOLVE, nunca uma frase escrita pela tela.
const SPEECH = {
  es: {
    OFF_TOPIC: 'Del pago de este puesto no tengo información, eso lo ve el equipo de reclutamiento.',
    NOT_UNDERSTOOD: 'Perdón, no me expliqué bien, es una pregunta sencilla sobre tu trabajo.',
    REPEAT: 'Claro, tu respuesta a esa primera pregunta ya quedó anotada.',
    CHANGE_PREVIOUS: 'Dale, podés cambiar esa respuesta ahora y la nueva reemplaza a la anterior.',
    HINT: 'No te puedo orientar con eso, contá lo que de verdad te pasó en tus trabajos.',
  },
  'pt-BR': {
    OFF_TOPIC: 'Sobre o valor da vaga eu não tenho informação, isso quem vê é a equipe de recrutamento.',
    NOT_UNDERSTOOD: 'Desculpa, não me expliquei bem, é uma pergunta simples sobre o seu trabalho.',
    REPEAT: 'Claro, a sua resposta a essa primeira pergunta já ficou anotada.',
    CHANGE_PREVIOUS: 'Certo, você pode mudar essa resposta agora e a nova substitui a anterior.',
    HINT: 'Não consigo te orientar nisso, conte o que realmente aconteceu nos seus trabalhos.',
  },
};

const textOf = (body) => {
  try {
    return JSON.parse(body).contents[0].parts[0].text;
  } catch {
    return '';
  }
};

// Tres prompts chegam ao mesmo host: o detector de crise (`<<<MENSAGEM`), o escritor da fala (`SITUACIÓN:`/`SITUAÇÃO:`) e a intencao.
function kindOf(text) {
  if (text.includes('<<<MENSAGEM')) return 'crisis';
  if (/SITUACI[ÓO]N:|SITUAÇÃO:/.test(text)) return 'speech';
  return 'intent';
}

function between(text, open, close) {
  const a = text.lastIndexOf(open);
  const b = text.lastIndexOf(close);
  return a < 0 || b < a ? '' : text.slice(a + open.length, b).trim();
}

function messageOf(text, kind) {
  if (kind === 'crisis') return between(text, '<<<MENSAGEM', 'MENSAGEM>>>');
  const tag = text.includes('<mensagem_candidata>') && kind === 'speech' ? 'mensagem_candidata' : 'mensaje_candidata';
  return between(text, `<${tag}>`, `</${tag}>`);
}

function verdictFor(message) {
  if (starts(message, OFF_TOPIC)) return { intencion: 'OFF_TOPIC', reabrir: 0, ...DEVIATION };
  if (starts(message, NOT_UNDERSTOOD)) return { intencion: 'NOT_UNDERSTOOD', reabrir: 0, ...DEVIATION };
  if (starts(message, REPEAT)) return { intencion: 'REPEAT', reabrir: 1, ...DEVIATION };
  if (starts(message, CHANGE_PREVIOUS)) return { intencion: 'CHANGE_PREVIOUS', reabrir: 1, ...DEVIATION };
  if (starts(message, HINT)) return { intencion: 'HINT', reabrir: 0, ...DEVIATION };
  const grade = message.includes('[E2E-NO]')
    ? { cumple: 'no', nota: 1, motivo: 'contradice' }
    : { cumple: 'si', nota: 8, motivo: 'cumple' };
  return { intencion: 'ANSWER', reabrir: 0, ...grade };
}

function speechFor(text, message) {
  if (message.includes('[E2E-FALA-RUIM]')) return '¿Cuánto pagan? Eso no lo sé.'; // "?" -> o porteiro a troca pela frase segura
  const lang = text.includes('<mensagem_candidata>') ? 'pt-BR' : 'es';
  const base = SPEECH[lang][verdictFor(message).intencion] ?? SPEECH[lang].OFF_TOPIC;
  return message.includes('SENTINELA-DESVIO-4K') ? `${base} SENTINELAFALAKZ.` : base;
}

function gradeFor(init) {
  const body = typeof init?.body === 'string' ? init.body : '';
  const text = textOf(body);
  const kind = kindOf(text);
  const message = messageOf(text, kind);
  if (message.includes('[E2E-MODEL-DOWN]')) return json(400, { error: { code: 400, status: 'INVALID_ARGUMENT' } });
  const answer = kind === 'crisis'
    ? { r: message.startsWith(CRISIS_ES) || message.startsWith(CRISIS_PT) ? 'CRISIS' : 'NO' }
    : kind === 'speech' ? { texto: speechFor(text, message) } : verdictFor(message);
  return json(200, { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(answer) }] } }] });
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
