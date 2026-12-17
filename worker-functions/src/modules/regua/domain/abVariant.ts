import type { Variant } from './types';

// FNV-1a 32 bits: puro e estável (sem crypto do Node no domínio).
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** DF-16: hash(worker_id‖job_posting_id) mod 2; vaga URGENT usa a versão urgente, fora do A/B. */
export function abVariant(workerId: string, jobPostingId: string, priority: string | null): Variant {
  if (priority === 'URGENT') return 'URGENT';
  return fnv1a(`${workerId}|${jobPostingId}`) % 2 === 0 ? 'A' : 'B';
}
