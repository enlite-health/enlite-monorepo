// So o e2e do pre-screening (T704, spec 120): o preload de Vertex de sempre + OIDC falso aceito pela guarda servico-a-servico.
// O prescreening-service chama o monolito (elegibilidade) com o token fixo 'e2e-oidc-token' (ver prescreening-vertex-stub.cjs).
require('/app/vertexInterceptPreload.orig.js');
const { OAuth2Client } = require('google-auth-library');
const real = OAuth2Client.prototype.verifyIdToken;
OAuth2Client.prototype.verifyIdToken = async function (opts) {
  if (opts && opts.idToken === 'e2e-oidc-token') {
    return { getPayload: () => ({ email: 'svc-e2e@e2e.iam', email_verified: true }) };
  }
  return real.call(this, opts);
};
