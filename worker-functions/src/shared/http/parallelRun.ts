/**
 * Card #42a (T307a, DS-2.3) — Parallel Run: o monólito responde NORMALMENTE; em paralelo o serviço candidato é chamado
 * (fire-and-forget, com timeout) e, DEPOIS que a resposta do monólito saiu (`finish`), compara e loga UMA linha.
 *
 * Garantias:
 *  - não atrasa a resposta: a comparação só roda no `finish`; a chamada ao candidato nunca é aguardada pelo request;
 *  - não rejeita: toda falha vira `status_b: 'timeout' | 'erro'`;
 *  - log só com metadado: método, rota TEMPLATE, candidato, status, booleano, contagem e ids de path — nunca corpo,
 *    header, query nem valor de campo (o corpo pode ter PII/texto clínico).
 */
import type { Request, Response } from 'express';
import { logger } from '../logging/Logger';
import { compareResponses, type RemoteSide } from './parallelRunCompare';
import type { RouteNormalization } from './parallelRunNormalization';

export interface ParallelRunLogEntry {
  event: 'parallel_run_comparado';
  method: string;
  route: string;
  candidate: string;
  status_a: number;
  status_b: number | 'timeout' | 'erro';
  /** null = não comparado (candidato falhou ou corpo do monólito grande demais). */
  bodies_equal: boolean | null;
  divergencias: number | null;
  /** Só params de path com nome terminado em `id` e valor com cara de id (`[A-Za-z0-9_-]{1,64}`). */
  resource_ids: Record<string, string>;
  /** Versão da regra de normalização aplicada; null = rota sem regra. */
  normalization_version: number | null;
}

export const defaultParallelLog = (e: ParallelRunLogEntry): void => { logger.info(e); };

/** Acima disso o corpo do monólito não é guardado (memória) e a linha sai sem comparar o corpo. */
const MAX_CAPTURE_BYTES = 1024 * 1024;
const ID_VALUE = /^[A-Za-z0-9_-]{1,64}$/;

export const isTimeoutError = (err: unknown): boolean => {
  const e = err as Error | undefined;
  return e?.name === 'TimeoutError' || e?.name === 'AbortError' || /abort/i.test(e?.message ?? '');
};

export function resourceIds(params: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (/id$/i.test(k) && v && ID_VALUE.test(v)) out[k] = v;
  return out;
}

/** Copia o que sai pelo `res` sem alterá-lo. `overflow` = passou do teto (corpo descartado). */
function captureResponse(res: Response): () => { body: Buffer; overflow: boolean } {
  const chunks: Buffer[] = [];
  let size = 0;
  let overflow = false;
  const keep = (chunk: unknown, enc?: unknown): void => {
    if (chunk == null || typeof chunk === 'function' || overflow) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string, typeof enc === 'string' ? (enc as BufferEncoding) : 'utf8');
    size += buf.length;
    if (size > MAX_CAPTURE_BYTES) { overflow = true; chunks.length = 0; } else chunks.push(buf);
  };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const write = res.write.bind(res) as (...a: any[]) => boolean;
  const end = res.end.bind(res) as (...a: any[]) => Response;
  res.write = ((chunk: any, enc?: any, cb?: any) => { keep(chunk, enc); return write(chunk, enc, cb); }) as typeof res.write;
  res.end = ((chunk?: any, enc?: any, cb?: any) => { keep(chunk, enc); return end(chunk, enc, cb); }) as typeof res.end;
  /* eslint-enable @typescript-eslint/no-explicit-any */
  return () => ({ body: Buffer.concat(chunks), overflow });
}

export interface ParallelRunTarget {
  method: string;
  /** Path TEMPLATE do ownership (nunca o path real). */
  route: string;
  candidate: string;
  params: Record<string, string | undefined>;
  rule?: RouteNormalization;
  /** Faz a chamada ao candidato (ID token + headers + fetch com timeout). Pode rejeitar: aqui vira timeout/erro. */
  call: () => Promise<globalThis.Response>;
  log: (e: ParallelRunLogEntry) => void;
}

/** Chame ANTES de passar o request adiante; devolve na hora (a comparação acontece no `finish`). */
export function observeParallelRun(res: Response, t: ParallelRunTarget): void {
  const snapshot = captureResponse(res);
  const remote: Promise<RemoteSide | 'timeout' | 'erro'> = (async () => {
    try {
      const up = await t.call();
      return { status: up.status, contentType: up.headers.get('content-type') ?? '', body: Buffer.from(await up.arrayBuffer()) };
    } catch (err) {
      return isTimeoutError(err) ? 'timeout' : 'erro';
    }
  })();
  res.once('finish', () => {
    void remote.then((b) => {
      const { body, overflow } = snapshot();
      const base = {
        event: 'parallel_run_comparado' as const, method: t.method, route: t.route, candidate: t.candidate,
        status_a: res.statusCode, resource_ids: resourceIds(t.params), normalization_version: t.rule?.version ?? null,
      };
      if (typeof b === 'string') { t.log({ ...base, status_b: b, bodies_equal: null, divergencias: null }); return; }
      if (overflow) { t.log({ ...base, status_b: b.status, bodies_equal: null, divergencias: base.status_a === b.status ? 0 : 1 }); return; }
      const a: RemoteSide = { status: res.statusCode, contentType: String(res.getHeader('content-type') ?? ''), body };
      const r = compareResponses(a, b, t.rule);
      t.log({ ...base, status_b: b.status, bodies_equal: r.bodiesEqual, divergencias: r.divergencias });
    }).catch(() => { /* comparador nunca derruba o processo; sem log = sem vazamento */ });
  });
}
