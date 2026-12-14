/**
 * DEC PR-2C (T207) — middleware `routeOwnership` (DF-4/DF-5): o próprio worker-functions é a façade do strangler.
 *
 * Lê `architecture/ownership.json` (fonte única das rotas × dono). Rota com `servedBy` ≠ `monolith` é repassada por HTTPS
 * ao serviço que a assumiu, com ID token OIDC (audience = URL do serviço) em `Authorization` e o token do usuário em
 * `X-Forwarded-Authorization` (o serviço revalida; nunca confia em claim repassado). Rota sem `servedBy` (hoje: as 502)
 * é NO-OP: `next()` na primeira linha, sem I/O. Este middleware NUNCA bloqueia rota do monolito: não há 403/404 aqui; o
 * único erro que ele produz é 502 sem corpo quando o upstream de uma rota JÁ extraída falha.
 *
 * Parallel Run (card #42a): rota GET com `parallelRun: "<servico>"` (e sem `servedBy` novo) continua no monólito; o serviço é
 * chamado em paralelo só para comparar e uma linha estruturada sai no `finish` (parallelRun.ts; regras por rota em parallelRunNormalization.ts).
 *
 * Log: só evento, método, path TEMPLATE, dono e serviço — nunca o path real, a query, o corpo nem a mensagem do erro.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { RequestHandler } from 'express';
import { GoogleAuth } from 'google-auth-library';
import { logger } from '../logging/Logger';
import { defaultParallelLog, isTimeoutError, observeParallelRun, type ParallelRunLogEntry } from './parallelRun';
import { routeKey } from './routeKey';
import { NORMALIZATION, validateNormalization, type NormalizationTable } from './parallelRunNormalization';

export interface OwnershipRoute {
  method: string;
  path: string;
  owner: string | null;
  /** Ausente (ou `monolith`) = ainda servida por este processo. */
  servedBy?: string;
  /**
   * Parallel Run (card #42a): `parallelRun: "<servico>"` com `servedBy` ausente/`monolith`. O monólito segue servindo; o
   * serviço é chamado em paralelo só para comparar (ver parallelRun.ts). Só `GET`: comparar escrita duplicaria o efeito.
   * Com `servedBy` ≠ `monolith` o roteamento vence e `parallelRun` é ignorado.
   */
  parallelRun?: string;
}

/** Única definição de "rota já extraída": `servedBy` presente e ≠ `monolith` (a trava T285 do CI usa a mesma). */
export const isExtracted = (r: OwnershipRoute): boolean => !!r.servedBy && r.servedBy !== 'monolith';

export type IdTokenHeaders = (audience: string) => Promise<Record<string, string>>;

export interface RouteOwnershipLogEntry {
  event: 'route_ownership_proxy_falhou' | 'route_ownership_sem_upstream' | 'route_ownership_arquivo_invalido' | 'route_ownership_parallel_run_so_get';
  method?: string;
  route?: string;
  owner?: string | null;
  servedBy?: string;
  reason?: 'timeout' | 'upstream_error' | 'sem_id_token' | 'ausente' | 'invalido';
}

export interface RouteOwnershipOptions {
  routes: readonly OwnershipRoute[];
  /** servedBy → URL base do serviço (também é a audience do ID token). `undefined` = não configurado. */
  upstreamUrl: (servedBy: string) => string | undefined;
  idTokenHeaders?: IdTokenHeaders;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  log?: (entry: RouteOwnershipLogEntry) => void;
  /** Parallel Run: timeout da chamada ao serviço candidato (default 3 s; nunca afeta a resposta do monólito). */
  parallelTimeoutMs?: number;
  parallelLog?: (entry: ParallelRunLogEntry) => void;
  parallelNormalization?: NormalizationTable;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_PARALLEL_TIMEOUT_MS = 3_000;
// RFC 9110 §7.6.1 + `host`/`content-length` (o fetch recalcula) + `content-encoding` (o fetch já descomprimiu).
const SKIP_REQ = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-authorization', 'proxy-connection', 'content-length', 'authorization', 'x-forwarded-authorization']);
const SKIP_RES = new Set(['connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'content-length', 'content-encoding']);

const defaultLog = (e: RouteOwnershipLogEntry): void => { logger.warn(e); };

/** ID token OIDC da SA do worker-functions (ADC) para a audience. Mesmo padrão de `HttpPresenceReader`/`TriagePruebaClient`. */
export function googleIdTokenHeaders(): IdTokenHeaders {
  const auth = new GoogleAuth();
  return async (audience) => {
    const client = await auth.getIdTokenClient(audience);
    const h = await client.getRequestHeaders();
    return { Authorization: h.get('authorization') ?? '' };
  };
}

/** `ROUTE_UPSTREAM_<SERVICO>` (traço vira `_`, caixa alta): `patient-service` → `ROUTE_UPSTREAM_PATIENT_SERVICE`. */
export function upstreamUrlFromEnv(env: NodeJS.ProcessEnv = process.env): (servedBy: string) => string | undefined {
  return (servedBy) => env[`ROUTE_UPSTREAM_${servedBy.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`] || undefined;
}

/** `worker-functions/{src,dist}/shared/http` → raiz do repo. Dentro da imagem Docker (contexto = worker-functions/) o arquivo não existe. */
const DEFAULT_OWNERSHIP_FILE = resolve(__dirname, '../../../../architecture/ownership.json');

/**
 * Rotas do entry `index` (o `jobs-only` é outro processo). Falha = `[]` (no-op) + aviso; nunca derruba o boot
 * (mesma regra do boot de permissões: servir sem a façade é pior que servir sem o proxy, e hoje nada é extraído).
 */
export function loadRouteOwnership(file: string = process.env.ROUTE_OWNERSHIP_FILE || DEFAULT_OWNERSHIP_FILE, warn: (e: RouteOwnershipLogEntry) => void = defaultLog): OwnershipRoute[] {
  let doc: { routes?: unknown };
  try {
    doc = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    warn({ event: 'route_ownership_arquivo_invalido', reason: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'ausente' : 'invalido' });
    return [];
  }
  if (!Array.isArray(doc?.routes)) {
    warn({ event: 'route_ownership_arquivo_invalido', reason: 'invalido' });
    return [];
  }
  return (doc.routes as Array<OwnershipRoute & { entry?: string }>).filter((r) => r != null && r.entry !== 'jobs-only');
}

// O inventário vivo devolve o path como fonte de regex do Express (`/\\.well-known`): desfaz o escape antes de comparar.
export const norm = (p: string): string => {
  const s = p.replace(/\\(.)/g, '$1');
  return (s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s).toLowerCase();
};

/** Rotas registradas no Express (`METHOD /path`) sem NENHUMA entrada (nem `owner: null` com pendência) no ownership. */
export function findUnownedRoutes(registered: ReadonlyArray<{ method: string; path: string }>, routes: readonly OwnershipRoute[]): string[] {
  const known = new Set(routes.map((r) => `${r.method.toUpperCase()} ${norm(r.path)}`));
  return registered
    .filter((r) => !known.has(`${r.method.toUpperCase()} ${norm(r.path)}`))
    .map((r) => `${r.method.toUpperCase()} ${r.path}`);
}

interface Compiled { route: OwnershipRoute; rx: RegExp; params: number; names: string[] }
/** Parallel Run ativo = marcado, ainda no monólito e `GET`. */
const isParallel = (r: OwnershipRoute): boolean => !!r.parallelRun && !isExtracted(r) && r.method.toUpperCase() === 'GET';
/** Cabeçalhos para o upstream: os do request (sem hop-by-hop/auth) + ID token em `authorization` e o do usuário em `x-forwarded-authorization`. */
function upstreamHeaders(req: { headers: Record<string, string | string[] | undefined> }, auth: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (!SKIP_REQ.has(k) && v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
  headers.authorization = auth.Authorization ?? '';
  if (req.headers.authorization) headers['x-forwarded-authorization'] = req.headers.authorization as string;
  return headers;
}

// shortcut: só `:param` (o ownership.json não tem `*`, `?` nem regex); upgrade quando surgir rota com esses casos.
function compile(route: OwnershipRoute): Compiled {
  const src = norm(route.path).split('/').map((seg) => (seg.startsWith(':') ? '([^/]+)' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/');
  const names = route.path.split('/').filter((seg) => seg.startsWith(':')).map((seg) => seg.slice(1));
  return { route, rx: new RegExp(`^${src}/?$`, 'i'), params: names.length, names };
}

export function routeOwnership(opts: RouteOwnershipOptions): RequestHandler {
  const log = opts.log ?? defaultLog;
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Só as extraídas entram no matcher; com tudo no monolito a lista é vazia e o middleware é um `next()`.
  // Toda rota entra (também as do monolito) para que `/patients/stats` (monolito) vença `/patients/:id` (extraída).
  const all = opts.routes.map(compile).sort((a, b) => a.params - b.params);
  const extracted = (c: Compiled): boolean => isExtracted(c.route);
  const normalization = opts.parallelNormalization ?? NORMALIZATION;
  validateNormalization(normalization);
  // `parallelRun` em rota que não é GET é recusado (aviso no boot) — comparar escrita executaria o efeito duas vezes.
  all.filter((c) => c.route.parallelRun && !isExtracted(c.route) && !isParallel(c.route)).forEach((c) =>
    log({ event: 'route_ownership_parallel_run_so_get', method: c.route.method, route: c.route.path, owner: c.route.owner, servedBy: c.route.parallelRun }));
  if (!all.some((c) => extracted(c) || isParallel(c.route))) return (_req, _res, next) => next();
  const parallelTimeoutMs = opts.parallelTimeoutMs ?? DEFAULT_PARALLEL_TIMEOUT_MS;
  const parallelLog = opts.parallelLog ?? defaultParallelLog;
  const idToken = opts.idTokenHeaders ?? googleIdTokenHeaders();
  const warned = new Set<string>();

  return async (req, res, next) => {
    const path = req.path;
    const hit = all.find((c) => c.route.method.toUpperCase() === req.method && c.rx.test(path));
    if (hit && isParallel(hit.route)) {
      // Decisão 14/12: este middleware roda ANTES da auth; sem `Authorization` o pedido é anônimo e não vira chamada sombra
      // (tráfego anônimo não pode amplificar carga no candidato). O monólito segue respondendo normalmente.
      if (!req.headers.authorization) return next();
      const { route } = hit;
      const candidate = route.parallelRun!;
      const url = opts.upstreamUrl(candidate);
      if (!url) {
        if (!warned.has(candidate)) { warned.add(candidate); log({ event: 'route_ownership_sem_upstream', method: route.method, route: route.path, owner: route.owner, servedBy: candidate }); }
        return next();
      }
      const m = hit.rx.exec(path);
      observeParallelRun(res, {
        method: route.method.toUpperCase(), route: route.path, candidate, log: parallelLog,
        params: Object.fromEntries(hit.names.map((n, i) => [n, m?.[i + 1]])),
        rule: normalization[routeKey(route.method, route.path)],
        call: async () => doFetch(`${url.replace(/\/$/, '')}${req.originalUrl}`, {
          method: 'GET', headers: upstreamHeaders(req, await idToken(url)), signal: AbortSignal.timeout(parallelTimeoutMs), redirect: 'manual',
        }),
      });
      return next();
    }
    if (!hit || !extracted(hit)) return next();

    const { route } = hit;
    const base = opts.upstreamUrl(route.servedBy!);
    const entry = { method: route.method, route: route.path, owner: route.owner, servedBy: route.servedBy };
    if (!base) {
      // Fail-open: a rota ainda existe no monolito durante o strangler; 502 aqui derrubaria rota que funciona.
      if (!warned.has(route.servedBy!)) { warned.add(route.servedBy!); log({ event: 'route_ownership_sem_upstream', ...entry }); }
      return next();
    }

    const fail = (reason: 'timeout' | 'upstream_error' | 'sem_id_token'): void => {
      log({ event: 'route_ownership_proxy_falhou', ...entry, reason });
      if (res.headersSent) res.destroy(); else res.status(502).end();
    };

    let auth: Record<string, string>;
    try { auth = await idToken(base); } catch { return fail('sem_id_token'); }

    const headers = upstreamHeaders(req, auth);

    try {
      // shortcut: corpo inteiro em memória (o app já aceita até 60 MB no json); upload grande/stream, quando uma rota assim for extraída.
      const chunks: Buffer[] = [];
      if (req.method !== 'GET' && req.method !== 'HEAD') for await (const c of req) chunks.push(Buffer.from(c));
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const up = await doFetch(`${base.replace(/\/$/, '')}${req.originalUrl}`, {
        method: req.method, headers, body, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual',
      });
      const payload = Buffer.from(await up.arrayBuffer());
      up.headers.forEach((v, k) => { if (!SKIP_RES.has(k)) res.setHeader(k, v); });
      res.status(up.status).end(payload);
    } catch (err) {
      fail(isTimeoutError(err) ? 'timeout' : 'upstream_error');
    }
  };
}
