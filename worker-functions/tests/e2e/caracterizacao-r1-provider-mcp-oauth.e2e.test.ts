/**
 * Caracterização R1 (provider) — PORTA MCP e CONSENTIMENTO OAUTH, 3 rotas (T280 nº 491, 492, 494; card #72, T283).
 *
 *   492 GET    /mcp/v1        (stateless: não suportado)
 *   491 DELETE /mcp/v1        (idem)
 *   494 POST   /oauth/consent (idToken do Firebase + requestContext assinado; só staff ativo)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o provider-service passar no mesmo teste: status e corpo.
 *
 * Por que EM PROCESSO (mesmo desenho de `agent-porta-078`): a stack de teste não monta o MCP (`MCP_ENABLED` só existe nos serviços
 * `worker-functions-mcp` de stg/prd), então `/mcp/v1` e `/oauth/consent` respondem 404 na API do contêiner. Aqui o teste sobe um `express` real,
 * monta o MESMO `mountMcpRoutes` de produção (com `MCP_OAUTH_ENABLED=true`, que monta `/oauth/consent` pelo mesmo `mountOAuthRoutes`) em
 * porta de loopback e fala com ele por HTTP de verdade (fetch). Nada do módulo é trocado: nem o guard, nem as capabilities, nem o lookup de staff.
 *
 * Efeitos para fora e como foram neutralizados:
 *   - 494 [FBAUTH] (T280: `consentRoutes.ts:78`, `admin.auth().verifyIdToken`): só chega ao Firebase com um idToken que SE PAREÇA com JWT; o teste
 *     manda texto sem forma de JWT — o SDK recusa localmente (nenhum fetch de certificados) e a rota responde 401. O 403/200 (idToken verificado de
 *     verdade + staff ativo) NÃO é caracterizável sem credencial real do Google/Firebase: fica FORA e é dito no PR.
 *   - 491/492: nenhum efeito (resposta fixa de 405; o guard de credencial do POST nem roda).
 *   - Prova de 0 chamada real: `espiarSockets()` (helper do L5) registra TODO `net.Socket.connect` do processo durante as chamadas; fora de loopback
 *     tem de dar `[]`, com controle do controle (um connect loopback de propósito aparece na lista, então "zero" não é cegueira do espião) —
 *     além da guarda de rede do jest (`scripts/rede-bloqueada-em-teste.cjs`, `setupFiles`).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - GET e DELETE em `/mcp/v1` respondem 405 SEM exigir credencial nenhuma (o POST irmão exige: 401 sem `Authorization`); mesmo com um `Authorization`
 *     inventado o 405 sai igual, porque o guard só está no POST.
 *   - `/oauth/consent`: a ordem das recusas é corpo (400) → requestContext (400) → idToken (401). Um requestContext inválido recebe a mensagem
 *     "Solicitud expirada" também quando NÃO expirou (assinado com outra chave, texto qualquer); a mensagem 401/400 é em espanhol, a do corpo
 *     ausente em inglês.
 *   - com o OAuth montado, `GET /oauth/consent` não existe (404 HTML do express), só o POST.
 */
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { espiarSockets } from './helpers/caracterizacaoL5';

const ISSUER = 'http://localhost:8080';
const CHAVE = 'crr1-chave-de-assinatura-sintetica-0123456789abcdef';
const OUTRA_CHAVE = 'crr1-outra-chave-de-assinatura-sintetica-fedcba9876543210';
const ENV: Record<string, string> = {
  MCP_OAUTH_ENABLED: 'true',
  MCP_OAUTH_ISSUER_URL: ISSUER,
  MCP_OAUTH_SIGNING_KEY: CHAVE,
  FIREBASE_WEB_API_KEY: 'crr1-chave-web-sintetica',
  FIREBASE_WEB_AUTH_DOMAIN: 'crr1.e2e.local',
};
const MENSAGEM_EXPIRADA = 'Solicitud expirada — volvé a intentar desde Claude';

describe('R1 · provider · porta MCP e consentimento OAuth — rotas 491, 492, 494 (caracterização pela borda)', () => {
  let server: Server;
  let url = '';
  let contexto = '';
  let espiao: ReturnType<typeof espiarSockets>;
  const envAnterior: Record<string, string | undefined> = {};

  const chamar = async (metodo: string, caminho: string, opts: { corpo?: unknown; headers?: Record<string, string> } = {}) => {
    const res = await fetch(`${url}${caminho}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...opts.headers },
      ...(opts.corpo === undefined ? {} : { body: JSON.stringify(opts.corpo) }),
    });
    const texto = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(texto); } catch { /* corpo não-JSON (HTML do express) */ }
    return { status: res.status, json, texto, tipo: res.headers.get('content-type') ?? '' };
  };

  beforeAll(async () => {
    espiao = espiarSockets();
    for (const [k, v] of Object.entries(ENV)) {
      envAnterior[k] = process.env[k];
      process.env[k] = v;
    }
    delete process.env.MCP_DB_RO_USER;
    const express = (await import('express')).default;
    const { mountMcpRoutes } = await import('../../src/modules/mcp/bootstrap/mountMcpRoutes');
    const { OAuthTokenService } = await import('../../src/modules/mcp/application/oauth/OAuthTokenService');
    const app = express();
    app.use(express.json());
    mountMcpRoutes(app, (await import('@shared/database/DatabaseConnection')).DatabaseConnection.getInstance().getPool());
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const pedido = { clientId: 'crr1-cliente', redirectUri: 'http://localhost:9/crr1-callback', codeChallenge: 'crr1-desafio', scope: 'mcp', state: 'crr1-estado' };
    contexto = new OAuthTokenService(CHAVE, new URL(ISSUER).origin).signConsentRequest(pedido);
  }, 60000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    espiao.restaurar();
    for (const [k, v] of Object.entries(envAnterior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  describe('492 GET e 491 DELETE /mcp/v1', () => {
    it('405 `{ error: "Method not allowed in stateless mode" }` em JSON, sem credencial; LISTA: o POST irmão sem credencial recusa com 401, GET/DELETE não', async () => {
      for (const metodo of ['GET', 'DELETE']) {
        const res = await chamar(metodo, '/mcp/v1');
        expect({ metodo, status: res.status, json: res.json }).toEqual({ metodo, status: 405, json: { error: 'Method not allowed in stateless mode' } });
        expect(res.tipo).toContain('application/json');
      }
      const post = await chamar('POST', '/mcp/v1', { corpo: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
      expect(post.status).toBe(401);
    });

    it('LISTA: um `Authorization` inventado não muda nada (o guard só existe no POST) — 405 igual; GET em outro caminho de /mcp é 404 HTML', async () => {
      for (const metodo of ['GET', 'DELETE']) {
        const res = await chamar(metodo, '/mcp/v1', { headers: { Authorization: 'Bearer crr1-credencial-inventada' } });
        expect([res.status, res.json]).toEqual([405, { error: 'Method not allowed in stateless mode' }]);
      }
      const outro = await chamar('GET', '/mcp/v2');
      expect([outro.status, outro.json]).toEqual([404, null]);
    });
  });

  describe('494 POST /oauth/consent', () => {
    it('400 `idToken and requestContext are required` para corpo vazio, campo ausente, vazio ou não-string (validação ANTES de olhar a assinatura)', async () => {
      const casos: unknown[] = [{}, { idToken: 'x' }, { requestContext: contexto }, { idToken: '', requestContext: contexto }, { idToken: 'x', requestContext: 7 }];
      for (const corpo of casos) {
        const res = await chamar('POST', '/oauth/consent', { corpo });
        expect({ corpo, status: res.status, json: res.json }).toEqual({ corpo, status: 400, json: { error: 'idToken and requestContext are required' } });
      }
    });

    it(`400 \`${MENSAGEM_EXPIRADA}\` para requestContext sem forma de JWT e para um assinado com OUTRA chave (LISTA: a mensagem diz "expirada" mesmo sem expirar)`, async () => {
      const { OAuthTokenService } = await import('../../src/modules/mcp/application/oauth/OAuthTokenService');
      const deOutraChave = new OAuthTokenService(OUTRA_CHAVE, new URL(ISSUER).origin).signConsentRequest({
        clientId: 'crr1-cliente', redirectUri: 'http://localhost:9/crr1-callback', codeChallenge: 'crr1-desafio', scope: 'mcp',
      });
      for (const requestContext of ['texto-qualquer', deOutraChave]) {
        const res = await chamar('POST', '/oauth/consent', { corpo: { idToken: 'crr1-sem-forma-de-jwt', requestContext } });
        expect({ status: res.status, json: res.json }).toEqual({ status: 400, json: { error: MENSAGEM_EXPIRADA } });
      }
    });

    it('401 `Sesión de Google inválida` com requestContext válido e idToken que o Firebase não reconhece; a recusa nunca vira 403/200 e nada sai do loopback (0 chamada real)', async () => {
      for (const idToken of ['crr1-sem-forma-de-jwt', 'a.b.c']) {
        const res = await chamar('POST', '/oauth/consent', { corpo: { idToken, requestContext: contexto } });
        expect({ idToken, status: res.status, json: res.json }).toEqual({ idToken, status: 401, json: { error: 'Sesión de Google inválida' } });
      }
      await espiao.controleDoControle(Number(new URL(url).port));
      expect(espiao.destinos.length).toBeGreaterThan(0);
      expect(espiao.foraDeLoopback()).toEqual([]);
    });

    it('LISTA: GET /oauth/consent não existe (404 HTML do express)', async () => {
      const res = await chamar('GET', '/oauth/consent');
      expect([res.status, res.json]).toEqual([404, null]);
      expect(res.texto).toContain('Cannot GET /oauth/consent');
    });
  });
});
