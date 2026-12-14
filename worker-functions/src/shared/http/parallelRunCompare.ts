/**
 * Card #42a (T307a, DS-2.3) — comparação PURA do Parallel Run: duas respostas → contagem de divergências + igualdade do
 * hash do corpo normalizado. Sem I/O, sem log, sem conhecimento de domínio/serviço (reaproveitável pelos 8 serviços).
 *
 * O resultado NUNCA carrega corpo nem valor de campo: só números e booleano (o corpo pode ter PII/texto clínico).
 */
import { createHash } from 'crypto';
import type { RouteNormalization } from './parallelRunNormalization';

export interface RemoteSide {
  status: number;
  contentType: string;
  body: Buffer;
}

export interface CompareResult {
  /** status diferente conta 1; + nº de folhas diferentes no corpo normalizado. */
  divergencias: number;
  /** sha256(corpo_a normalizado) === sha256(corpo_b normalizado). */
  bodiesEqual: boolean;
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const isObj = (v: unknown): v is { [k: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON com chaves ordenadas: a mesma estrutura gera sempre a mesma string (base do hash). */
export function canonical(v: Json): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

function strip(node: Json | undefined, segs: string[]): void {
  if (Array.isArray(node)) { node.forEach((n) => strip(n, segs)); return; }
  if (!isObj(node) || !segs.length) return;
  const [head, ...rest] = segs;
  if (rest.length === 0) delete node[head]; else strip(node[head], rest);
}

const byCanonical = (a: Json, b: Json): number => { const x = canonical(a); const y = canonical(b); return x < y ? -1 : x > y ? 1 : 0; };

function sortAt(node: Json | undefined, segs: string[]): void {
  if (Array.isArray(node)) { if (segs.length === 0) node.sort(byCanonical); else node.forEach((n) => sortAt(n, segs)); return; }
  if (!isObj(node) || !segs.length) return;
  const [head, ...rest] = segs;
  if (rest.length === 0 && Array.isArray(node[head])) (node[head] as Json[]).sort(byCanonical); else sortAt(node[head], rest);
}

const segments = (p: string): string[] => (p === '$' ? [] : p.split('.'));

/** Aplica a regra da rota SOBRE UMA CÓPIA (não altera o corpo recebido). */
export function normalize(doc: Json, rule?: RouteNormalization): Json {
  const copy = JSON.parse(JSON.stringify(doc)) as Json;
  if (!rule) return copy;
  rule.ignore.forEach((f) => strip(copy, segments(f.path)));
  // Interiores primeiro: a ordem do array externo depende do conteúdo já ordenado dos internos.
  [...(rule.unordered ?? [])].sort((a, b) => segments(b).length - segments(a).length).forEach((p) => sortAt(copy, segments(p)));
  return copy;
}

/** Nº de folhas diferentes (valor, chave ausente, elemento a mais). */
export function countDiffs(a: Json | undefined, b: Json | undefined): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    let n = 0;
    for (let i = 0; i < Math.max(a.length, b.length); i++) n += i >= a.length || i >= b.length ? 1 : countDiffs(a[i], b[i]);
    return n;
  }
  if (isObj(a) && isObj(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].reduce((n, k) => n + (k in a && k in b ? countDiffs(a[k], b[k]) : 1), 0);
  }
  return a === b ? 0 : 1;
}

const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

/** JSON só quando o content-type diz; qualquer outro tipo (ou JSON inválido) é comparado byte a byte. */
function parse(side: RemoteSide): { json: Json } | { raw: Buffer } {
  if (/json/i.test(side.contentType)) {
    try { return { json: JSON.parse(side.body.toString('utf8')) as Json }; } catch { /* cai no cru */ }
  }
  return { raw: side.body };
}

export function compareResponses(a: RemoteSide, b: RemoteSide, rule?: RouteNormalization): CompareResult {
  const statusDiff = a.status === b.status ? 0 : 1;
  const pa = parse(a);
  const pb = parse(b);
  if ('json' in pa && 'json' in pb) {
    const na = normalize(pa.json, rule);
    const nb = normalize(pb.json, rule);
    return { divergencias: statusDiff + countDiffs(na, nb), bodiesEqual: sha256(canonical(na)) === sha256(canonical(nb)) };
  }
  const ra = 'raw' in pa ? pa.raw : Buffer.from(canonical(pa.json));
  const rb = 'raw' in pb ? pb.raw : Buffer.from(canonical(pb.json));
  const equal = sha256(ra) === sha256(rb);
  return { divergencias: statusDiff + (equal ? 0 : 1), bodiesEqual: equal };
}
