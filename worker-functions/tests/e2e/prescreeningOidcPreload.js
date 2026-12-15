// So o e2e do pre-screening (T704, spec 120): o preload de Vertex de sempre + OIDC falso aceito pela guarda servico-a-servico.
// O prescreening-service chama o monolito (elegibilidade) com o token fixo 'e2e-oidc-token' (ver prescreening-vertex-stub.cjs).
// No sentido inverso (T706: o operador Publica e o monolito carrega o questionario no servico REAL) o monolito tambem assina
// com esse token: `getIdTokenClient` da SA nao existe no container, e o stub do servico aceita 'e2e-oidc-token' como `wf-e2e@e2e.iam`.
require('/app/vertexInterceptPreload.orig.js');
const { OAuth2Client, GoogleAuth } = require('google-auth-library');
GoogleAuth.prototype.getIdTokenClient = async () => ({
  getRequestHeaders: async () => new Headers({ authorization: 'Bearer e2e-oidc-token' }),
});
const real = OAuth2Client.prototype.verifyIdToken;
OAuth2Client.prototype.verifyIdToken = async function (opts) {
  if (opts && opts.idToken === 'e2e-oidc-token') {
    return { getPayload: () => ({ email: 'svc-e2e@e2e.iam', email_verified: true }) };
  }
  return real.call(this, opts);
};

// T706 (CA-11): o webhook da Talentum, fora do modo mock de auth, valida o `X-Partner-Key` na API de chaves do Google
// (`GoogleApiKeyValidator` -> apikeys.googleapis.com). Aqui so essa consulta e respondida (chave `e2e-talentum`, nome de exibicao
// `talentum-e2e`, cadastrado em `webhook_partners` pelo e2e); qualquer outro pedido vai ao cliente real.
const realGetClient = GoogleAuth.prototype.getClient;
const apiKeyReply = (url) =>
  url.startsWith('https://apikeys.googleapis.com/v2/keys:lookupKey') ? { data: { name: 'keys/e2e-talentum' } }
    : url === 'https://apikeys.googleapis.com/v2/keys/e2e-talentum' ? { data: { name: 'keys/e2e-talentum', displayName: 'talentum-e2e' } }
      : null;
GoogleAuth.prototype.getClient = async function (...args) {
  const real = await realGetClient.apply(this, args).catch(() => null);
  return new Proxy(real ?? {}, {
    get: (target, prop) =>
      prop === 'request'
        ? async (opts) => apiKeyReply(String(opts?.url)) ?? target.request(opts)
        : target[prop],
  });
};
