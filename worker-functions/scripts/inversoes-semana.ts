/**
 * inversoes-semana.ts (spec 116, T309, D-25) — SÓ LEITURA.
 *
 * Imprime contagens de inversão do veredito do motor pelo humano: por semana (segunda a domingo, hora de Buenos Aires),
 * por origem, por (de, para) e por motivo, mais os ids de sessão. Sem rota HTTP nem tela. a coluna crua de autoria não sai daqui.
 *
 * Uso (quem opera, com o papel de leitura do banco e o proxy já aberto):
 *   DATABASE_URL=... npx ts-node -r tsconfig-paths/register scripts/inversoes-semana.ts
 */
import { Pool } from 'pg';
import { listVerdictInversions, type VerdictInversion } from '@modules/matching/infrastructure/VerdictInversionReadRepository';

const BA = 'America/Argentina/Buenos_Aires';

/** Segunda-feira (AAAA-MM-DD) da semana de `d`, no relógio de Buenos Aires. */
export function weekStartBA(d: Date): string {
  const day = d.toLocaleDateString('en-CA', { timeZone: BA }); // AAAA-MM-DD
  const t = new Date(`${day}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

export function summarize(rows: VerdictInversion[]) {
  const count = (key: (r: VerdictInversion) => string) => {
    const out: Record<string, number> = {};
    for (const r of rows) out[key(r)] = (out[key(r)] ?? 0) + 1;
    return out;
  };
  return {
    total: rows.length,
    porSemana: count((r) => weekStartBA(r.inverted_at)),
    porOrigem: count((r) => r.origem),
    porDePara: count((r) => `${r.engine_verdict}: ${r.old_value ?? 'NULL'} -> ${r.new_value}`),
    porMotivo: count((r) => r.reason_category ?? 'SEM_MOTIVO'),
    sessoes: rows.map((r) => r.session_id),
  };
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL ausente');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    console.log(JSON.stringify(summarize(await listVerdictInversions(pool)), null, 2));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
}
