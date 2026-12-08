/**
 * Peças comuns dos testes de CARACTERIZAÇÃO dos lotes L5 (auth), L6 (permission) e L7 (media) — card #72, T283.
 *
 * Mesmo objetivo de `caracterizacaoL1.ts`: gravar o que a rota FAZ HOJE no monólito. Aqui só mora a massa que 2+ arquivos
 * `caracterizacao-l5/l6/l7-*` semeiam; o resto (clientes HTTP, pool, UUID_INEXISTENTE) vem de `caracterizacaoL1.ts`.
 * Massa sempre sintética (uid/e-mail `crl5-*`), sem PII, sem texto clínico.
 */
import { randomUUID } from 'crypto';
import type { Pool } from 'pg';

export const TENANT_L5 = '00000000-0000-0000-0000-000000000001';
export const PREFIXO_L5 = 'crl5-';

/** Staff com NOME próprio (o painel "Celular perdido" lê `users.display_name`). `staffAuth` cria um placeholder sem nome; este INSERT o substitui. */
export async function semearUsuarioStaff(
  pool: Pool,
  uid: string,
  opts: { nome?: string; role?: 'admin' | 'recruiter' } = {},
): Promise<void> {
  await pool.query(
    `INSERT INTO users (firebase_uid, email, role, display_name, status, is_active, tenant_id)
     VALUES ($1, $2, $3, $4, 'ACTIVE', true, $5)
     ON CONFLICT (firebase_uid) DO UPDATE SET display_name = EXCLUDED.display_name, role = EXCLUDED.role`,
    [uid, `${uid}@e2e.local`, opts.role ?? 'recruiter', opts.nome ?? `Operador ${uid}`, TENANT_L5],
  );
}

/** Ficha mínima de prestador (nome cifrado em base64 = passthrough do KMS de teste). Devolve `{ id, authUid }`. */
export async function semearWorkerSintetico(pool: Pool, prefixo = PREFIXO_L5): Promise<{ id: string; authUid: string }> {
  const id = randomUUID();
  const authUid = `${prefixo}w-${id}`;
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, country, timezone, first_name_encrypted, last_name_encrypted)
     VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires', $4, $5)`,
    [id, authUid, `${authUid}@e2e.local`, Buffer.from('Prestador', 'utf8').toString('base64'), Buffer.from('Sintetico', 'utf8').toString('base64')],
  );
  return { id, authUid };
}

/** Apaga o que `semearWorkerSintetico` e os testes de aparelho criaram (aparelho primeiro: FK para `workers`). */
export async function limparWorkersSinteticos(pool: Pool, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await pool.query(`DELETE FROM worker_devices WHERE worker_id = ANY($1::uuid[])`, [ids]);
  await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ids]);
}
