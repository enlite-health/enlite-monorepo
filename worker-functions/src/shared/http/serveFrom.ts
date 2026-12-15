/**
 * D948 — proxy do strangler DEPOIS da auth. `routeOwnership` roda antes de `authMiddleware`; um `servedBy` ali pularia
 * `staffOnly` e as células. Aqui o router mantém a cadeia inteira da rota e só o handler FINAL é trocado: `withServedByGate`
 * embrulha o último handler de cada rota do router; se a rota (método + `baseUrl` + path registrado) está extraída em
 * `ownership.json`, o pedido vai ao serviço dono e o handler do monólito não roda; senão o handler original segue.
 *
 * Ao serviço vão: ID token da façade (audience = URL do upstream) em `Authorization`, o token do usuário em
 * `X-Forwarded-Authorization` e o ator já autenticado em `X-Actor-Uid/-Country/-Roles` (nunca o do cliente; sem cookie).
 * Log: só evento, método, path TEMPLATE e serviço (nunca o path real, a query, o corpo nem a mensagem do erro).
 */
import type { Request, RequestHandler, Response, Router } from 'express';
import { isTimeoutError } from './parallelRun';
import {
  googleIdTokenHeaders, isExtracted, loadRouteOwnership, norm, upstreamHeaders, upstreamUrlFromEnv,
  type IdTokenHeaders, type OwnershipRoute, type RouteOwnershipLogEntry,
} from './routeOwnership';
import { logger } from '../logging/Logger';

export interface ServedByOptions {
  routes: readonly OwnershipRoute[];
  /** servedBy → URL base do serviço (também é a audience do ID token). `undefined` = não configurado. */
  upstreamUrl: (servedBy: string) => string | undefined;
  idTokenHeaders?: IdTokenHeaders;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  log?: (entry: RouteOwnershipLogEntry) => void;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const SKIP_RES = new Set(['connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'content-length', 'content-encoding']);
const defaultLog = (e: RouteOwnershipLogEntry): void => { logger.warn(e); };
const keyOf = (method: string, path: string): string => `${method.toUpperCase()} ${norm(path)}`;

/** Ator autenticado → headers para o serviço. Só do `req.user` (que a auth já validou); ausente = sem header. */
function actorHeaders(req: Request): Record<string, string> {
  const u = req.user;
  const roles = u?.roles?.length ? u.roles : u?.role ? [u.role] : [];
  const h: Record<string, string> = {};
  if (u?.uid) h['x-actor-uid'] = u.uid;
  if (u?.country) h['x-actor-country'] = u.country;
  if (roles.length) h['x-actor-roles'] = roles.join(',');
  return h;
}

/**
 * Handler final reutilizável: repassa o pedido (já autenticado) ao `service`. Sem URL configurada cai no `next()` (fail-open:
 * a rota ainda existe no monólito durante o strangler). Upstream fora do ar = 502 sem corpo.
 */
export function serveFrom(service: string, opts: Omit<ServedByOptions, 'routes'>): (req: Request, res: Response, next: () => void) => Promise<void> | void {
  const log = opts.log ?? defaultLog;
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const idToken = opts.idTokenHeaders ?? googleIdTokenHeaders();
  let warned = false;

  return async (req, res, next) => {
    const base = opts.upstreamUrl(service);
    const route = req.route as { path?: string } | undefined;
    const entry = { method: req.method, route: `${req.baseUrl}${route?.path ?? ''}`, servedBy: service };
    if (!base) {
      if (!warned) { warned = true; log({ event: 'route_ownership_sem_upstream', ...entry }); }
      return next();
    }
    const fail = (reason: 'timeout' | 'upstream_error' | 'sem_id_token'): void => {
      log({ event: 'route_ownership_proxy_falhou', ...entry, reason });
      if (res.headersSent) res.destroy(); else res.status(502).end();
    };

    let auth: Record<string, string>;
    try { auth = await idToken(base); } catch { return fail('sem_id_token'); }
    const headers = { ...upstreamHeaders(req, auth), ...actorHeaders(req) };

    try {
      // shortcut: o `express.json` global já consumiu o corpo; reenvia JSON re-serializado. Upload (multipart)/corpo não-JSON
      // não é repassado — upgrade (stream) quando uma rota assim for extraída.
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.body && Object.keys(req.body).length > 0;
      if (hasBody) headers['content-type'] = 'application/json';
      const up = await doFetch(`${base.replace(/\/$/, '')}${req.originalUrl}`, {
        method: req.method, headers, body: hasBody ? JSON.stringify(req.body) : undefined, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual',
      });
      const payload = Buffer.from(await up.arrayBuffer());
      up.headers.forEach((v, k) => { if (!SKIP_RES.has(k)) res.setHeader(k, v); });
      res.status(up.status).end(payload);
    } catch (err) {
      fail(isTimeoutError(err) ? 'timeout' : 'upstream_error');
    }
  };
}

/** Embrulha o handler FINAL: rota extraída → `serveFrom(dono)`; senão chama o handler original com `(req, res, next)`. */
export type FinalHandlerGate = (final: RequestHandler) => RequestHandler;

export function servedByGate(opts: ServedByOptions): FinalHandlerGate {
  const owners = new Map(opts.routes.filter(isExtracted).map((r) => [keyOf(r.method, r.path), r.servedBy!]));
  const proxies = new Map<string, ReturnType<typeof serveFrom>>();
  return (final) => (req, res, next) => {
    const path = (req.route as { path?: unknown } | undefined)?.path;
    const service = owners.size && typeof path === 'string' ? owners.get(keyOf(req.method, `${req.baseUrl}${path}`)) : undefined;
    if (!service) return final(req, res, next);
    let proxy = proxies.get(service);
    if (!proxy) proxies.set(service, proxy = serveFrom(service, opts));
    // Sem upstream configurado o proxy chama `next()` e o handler do monólito responde (fail-open).
    return void proxy(req, res, () => final(req, res, next));
  };
}

const MARK = Symbol.for('enlite.servedByGate');
type Layer = { handle: RequestHandler & { [MARK]?: true } };
type RouterInternals = { stack: Array<{ route?: { stack: Layer[] } }> };

/**
 * Instala o gate no handler final de TODA rota do `router` (idempotente). Chamar na fábrica do router, depois de declarar as
 * rotas: o handler final é o último da pilha, logo `staffOnly`/`perm.require`/trilha já rodaram quando o gate decide.
 * shortcut: só rotas diretas do router (não sub-routers montados com `.use`) com path string — o `ownership.json` só tem esse formato.
 */
export function withServedByGate<R extends Router>(router: R, opts: ServedByOptions = defaultOptions()): R {
  const wrap = servedByGate(opts);
  for (const l of (router as unknown as RouterInternals).stack) {
    const last = l.route?.stack[l.route.stack.length - 1];
    if (!last || last.handle[MARK]) continue;
    last.handle = Object.assign(wrap(last.handle), { [MARK]: true as const });
  }
  return router;
}

/** Config de produção: `ownership.json` + `ROUTE_UPSTREAM_<SERVICO>`, lidos no boot (a fábrica do router roda 1x). Sem rota extraída o gate é só uma chamada a mais. */
const defaultOptions = (): ServedByOptions => ({ routes: loadRouteOwnership(), upstreamUrl: upstreamUrlFromEnv() });
