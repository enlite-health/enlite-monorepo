/**
 * data-fix-liberar-telefone-cascos.ts
 *
 * Passo SEPARADO do deploy (openspec: merge-libera-telefone-dos-cascos, Q4). O conserto do merge só cobre merges
 * FUTUROS; este script limpa o telefone dos cascos que já existem e que seguram um número que a sobrevivente (raiz
 * ativa da cadeia) NÃO tem: é o conjunto exposto ao `PHONE_IN_USE` do `phone/confirm`.
 *
 * Alvo (fechado): casco (merged_into_id NOT NULL, deleted_at NULL) com phone não vazio, cuja raiz ativa tem OUTRO
 * telefone normalizado. FICAM FORA: casco com o mesmo número normalizado da sobrevivente (formato diferente), casco
 * cuja sobrevivente não tem telefone, raiz apagada/mesclada, `ana_care_id` (Q3) e casco SEM snapshot de merge com o
 * telefone (rastro que o torna achável pelo webhook do Talentum; sem ele a limpeza criaria duplicata).
 *
 * Segurança:
 *   - DRY-RUN POR PADRÃO: sem `--apply` só LÊ e imprime CONTAGENS (nenhum id, nenhum telefone, nada de PII).
 *   - `--apply` exige `--expected <N>` (a contagem aprovada) E `--backup-file <caminho>`.
 *   - O backup (jsonl: id, phone, phone_encrypted) é gravado ANTES do UPDATE, com modo 0600 e sem sobrescrever;
 *     contém PII: guardar FORA do repo, dentro do perímetro. Só o caminho e a contagem são impressos.
 *   - UPDATE em transação única; rowcount != N ou exposição restante != 0 => ROLLBACK (nada muda).
 *   - `--restore <arquivo>` desfaz a partir do backup (dry-run por padrão; `--apply` escreve). Só restaura onde o
 *     phone atual é NULL; colisão de índice único derruba a transação inteira.
 *
 * NÃO RODAR EM PRD sem aprovação nomeada do Gabriel ("pode limpar os N cascos") e DEPOIS do deploy do conserto.
 *
 * Uso (DATABASE_URL aponta para o alvo; cloud-sql-proxy de prd só com a aprovação acima):
 *   npx ts-node -r tsconfig-paths/register scripts/data-fix-liberar-telefone-cascos.ts
 *   npx ts-node -r tsconfig-paths/register scripts/data-fix-liberar-telefone-cascos.ts --apply --expected 121 --backup-file /caminho/fora/do/repo/cascos.jsonl
 *   npx ts-node -r tsconfig-paths/register scripts/data-fix-liberar-telefone-cascos.ts --restore /caminho/cascos.jsonl [--apply]
 */

import { Pool, PoolClient } from 'pg';
import * as fs from 'fs';
import { withActorContext } from '@shared/database/actorContext';
import { systemActor } from '@shared/audit/actorSource';

const ACTOR = systemActor('data-fix-liberar-telefone-cascos');

/**
 * Rastro que mantém o casco ACHÁVEL depois de limpo: o webhook do Talentum acha o casco pelo telefone antigo no
 * snapshot do merge (WorkerRepository.findByPhoneCandidates, includeMerged). Limpar um casco SEM esse snapshot (merge
 * legado, sem auditoria) o tornaria invisível e o webhook criaria worker duplicado: fica fora do alvo (falha fechada).
 */
const TRACE_SQL = `EXISTS (
       SELECT 1 FROM worker_merge_snapshots s
        WHERE s.absorbed_worker_id = w.id AND s.undone_at IS NULL
          AND s.payload->'worker_row'->>'phone' = w.phone)`;

/** Casco -> raiz ativa (segue merged_into_id, teto de 10 saltos) e filtra os que seguram número que a raiz não tem. */
const EXPOSED_BASE_SQL = `
  WITH RECURSIVE chain AS (
    SELECT w.id AS casco_id, w.merged_into_id AS cur, 1 AS depth
      FROM workers w
     WHERE w.merged_into_id IS NOT NULL AND w.deleted_at IS NULL AND w.phone IS NOT NULL AND w.phone <> ''
    UNION ALL
    SELECT c.casco_id, p.merged_into_id, c.depth + 1
      FROM chain c JOIN workers p ON p.id = c.cur
     WHERE p.merged_into_id IS NOT NULL AND c.depth < 10
  )
  SELECT DISTINCT c.casco_id AS id
    FROM chain c
    JOIN workers r ON r.id = c.cur AND r.merged_into_id IS NULL AND r.deleted_at IS NULL
    JOIN workers w ON w.id = c.casco_id
   WHERE r.phone IS NOT NULL AND r.phone <> ''
     AND r.phone_normalized IS NOT NULL AND w.phone_normalized IS NOT NULL
     AND r.phone_normalized <> w.phone_normalized`;

/** Alvo do --apply: exposto E com rastro (achável depois de limpo). */
const EXPOSED_IDS_SQL = `${EXPOSED_BASE_SQL}
     AND ${TRACE_SQL}`;

interface Args {
  apply: boolean;
  expected: number | null;
  backupFile: string | null;
  restoreFile: string | null;
}

export function parseArgs(argv: string[]): Args {
  const val = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  const expected = val('--expected');
  return {
    apply: argv.includes('--apply'),
    expected: expected !== null ? Number(expected) : null,
    backupFile: val('--backup-file'),
    restoreFile: val('--restore'),
  };
}

export async function countExposed(client: Pick<PoolClient, 'query'>): Promise<number> {
  const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM (${EXPOSED_IDS_SQL}) x`);
  return Number(rows[0].n);
}

/** Casco exposto (mesma regra de alvo) que NÃO tem o rastro: fica de fora do --apply. Só contagem. */
export async function countExposedWithoutTrace(client: Pick<PoolClient, 'query'>): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `SELECT count(*) AS n FROM (${EXPOSED_BASE_SQL}) x JOIN workers w ON w.id = x.id WHERE NOT ${TRACE_SQL}`,
  );
  return Number(rows[0].n);
}

async function countCascos(client: Pick<PoolClient, 'query'>): Promise<number> {
  const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM workers WHERE merged_into_id IS NOT NULL`);
  return Number(rows[0].n);
}

export async function liberar(pool: Pool, args: Args): Promise<{ exposedBefore: number; updated: number; exposedAfter: number; cascosTotal: number; semRastro: number }> {
  const { expected, backupFile } = args;
  if (!args.apply) {
    const exposedBefore = await countExposed(pool);
    return { exposedBefore, updated: 0, exposedAfter: exposedBefore, cascosTotal: await countCascos(pool), semRastro: await countExposedWithoutTrace(pool) };
  }
  if (expected === null || !Number.isInteger(expected) || expected < 0) throw new Error('--apply exige --expected <N> (contagem aprovada)');
  if (!backupFile) throw new Error('--apply exige --backup-file <caminho> (fora do repo)');

  return withActorContext(
    pool,
    async (client) => {
      const exposedBefore = await countExposed(client);
      if (exposedBefore !== expected) throw new Error(`contagem atual (${exposedBefore}) difere da aprovada (${expected}): nada foi alterado`);
      const cascosTotal = await countCascos(client);

      // Trava as linhas do conjunto e grava o backup ANTES de qualquer UPDATE.
      const { rows } = await client.query<{ id: string; phone: string; phone_encrypted: string | null }>(
        `SELECT id, phone, phone_encrypted FROM workers WHERE id IN (${EXPOSED_IDS_SQL}) ORDER BY id FOR UPDATE`,
      );
      if (rows.length !== expected) throw new Error(`linhas travadas (${rows.length}) difere da aprovada (${expected})`);
      const fd = fs.openSync(backupFile, 'wx', 0o600);
      try {
        fs.writeSync(fd, rows.map((r) => JSON.stringify({ id: r.id, phone: r.phone, phone_encrypted: r.phone_encrypted })).join('\n') + '\n');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      const upd = await client.query(
        `UPDATE workers SET phone = NULL, phone_encrypted = NULL, updated_at = NOW() WHERE id = ANY($1::uuid[])`,
        [rows.map((r) => r.id)],
      );
      if (upd.rowCount !== expected) throw new Error(`rowcount ${upd.rowCount} != ${expected}: ROLLBACK`);
      const exposedAfter = await countExposed(client);
      if (exposedAfter !== 0) throw new Error(`exposição restante ${exposedAfter} != 0: ROLLBACK`);
      if ((await countCascos(client)) !== cascosTotal) throw new Error('total de cascos mudou: ROLLBACK');
      return { exposedBefore, updated: upd.rowCount ?? 0, exposedAfter, cascosTotal, semRastro: await countExposedWithoutTrace(client) };
    },
    ACTOR,
  );
}

export async function restaurar(pool: Pool, file: string, apply: boolean): Promise<{ inFile: number; restorable: number; restored: number }> {
  const entries = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    .map((l) => JSON.parse(l) as { id: string; phone: string; phone_encrypted: string | null });
  const ids = entries.map((e) => e.id);
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM workers WHERE id = ANY($1::uuid[]) AND phone IS NULL`, [ids],
  );
  const restorable = Number(rows[0].n);
  if (!apply) return { inFile: entries.length, restorable, restored: 0 };
  const restored = await withActorContext(
    pool,
    async (client) => {
      let n = 0;
      for (const e of entries) {
        const r = await client.query(
          `UPDATE workers SET phone = $2, phone_encrypted = $3, updated_at = NOW() WHERE id = $1::uuid AND phone IS NULL`,
          [e.id, e.phone, e.phone_encrypted],
        );
        n += r.rowCount ?? 0;
      }
      return n;
    },
    ACTOR,
  );
  return { inFile: entries.length, restorable, restored };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    if (args.restoreFile) {
      const r = await restaurar(pool, args.restoreFile, args.apply);
      console.log(`[restore] modo=${args.apply ? 'APPLY' : 'DRY-RUN'} no_arquivo=${r.inFile} restauraveis=${r.restorable} restaurados=${r.restored}`);
      return;
    }
    const r = await liberar(pool, args);
    console.log(`[data-fix] modo=${args.apply ? 'APPLY' : 'DRY-RUN'} cascos_total=${r.cascosTotal} expostos_antes=${r.exposedBefore} atualizados=${r.updated} expostos_depois=${r.exposedAfter} expostos_sem_rastro_fora_do_alvo=${r.semRastro}`);
    if (!args.apply) console.log('[data-fix] nada foi escrito. Para aplicar: --apply --expected <N> --backup-file <caminho fora do repo>');
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    // Só a mensagem: a do Postgres pode ecoar a linha (PII); aqui as nossas não carregam dado.
    const e = err as { code?: string; message?: string };
    console.error(`[data-fix] ERRO ${e.code ?? ''} ${e.code ? '' : e.message ?? ''}`.trim());
    process.exit(1);
  });
}
