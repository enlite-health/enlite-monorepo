/**
 * chat-117-medidas.ts — le `chat-117-medidas.md` (copia da regua da spec 117) e entrega id -> valor esperado (CA-9).
 * Tabela principal: `| id | valor | unidade | metodo |`. Secao "Desvios declarados": `| id | valor | motivo |`, e o valor dela
 * vale no lugar da linha original (acessibilidade vence a cor exata). Nao ha numero escrito a mao no teste.
 */
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

export interface Medida {
  id: string;
  /** px (numero) ou hex minusculo (`#rrggbb`). */
  value: number | string;
  unit: 'px' | 'hex';
  /** true quando o valor veio de "Desvios declarados". */
  desvio: boolean;
}

const ID = /^[a-z]+(\.[A-Za-z]+)+$/;
const HEX = /^#[0-9a-fA-F]{6}$/;

function cells(line: string): string[] {
  return line.split('|').slice(1, -1).map((c) => c.trim());
}

function parseValue(raw: string): { value: number | string; unit: 'px' | 'hex' } {
  const first = raw.replace(/`/g, '').split(/\s+/)[0];
  if (HEX.test(first)) return { value: first.toLowerCase(), unit: 'hex' };
  const n = Number(first);
  if (Number.isNaN(n)) throw new Error(`medida ilegivel: "${raw}"`);
  return { value: n, unit: 'px' };
}

export function readMedidas(file = join(dirname(fileURLToPath(import.meta.url)), 'chat-117-medidas.md')): Medida[] {
  const lines = readFileSync(file, 'utf8').split('\n');
  const desviosAt = lines.findIndex((l) => /^## Desvios declarados/.test(l));
  if (desviosAt < 0) throw new Error('secao "Desvios declarados" ausente na copia das medidas');
  const out = new Map<string, Medida>();
  lines.forEach((line, n) => {
    if (!line.startsWith('|')) return;
    const c = cells(line);
    if (!ID.test(c[0] ?? '')) return;
    out.set(c[0], { id: c[0], ...parseValue(c[1]), desvio: n > desviosAt });
  });
  return [...out.values()];
}
