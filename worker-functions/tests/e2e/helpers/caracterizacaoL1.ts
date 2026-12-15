/**
 * Peças comuns dos testes de CARACTERIZAÇÃO do lote L1 (patient-service) — card #72, T283.
 *
 * Objetivo dos arquivos `caracterizacao-l1-*.e2e.test.ts`: gravar o que a rota FAZ HOJE no monólito (status, forma do corpo,
 * efeito no banco), pela borda (HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado). Comportamento que
 * parece errado é gravado como está e marcado com `// LISTA:` — NÃO é conserto, e o teste existe para morrer se ele mudar sem
 * querer durante a extração do serviço.
 *
 * Massa sempre sintética (prefixo `crl1-`), sem texto clínico, sem PII real.
 */
import axios, { type AxiosInstance } from 'axios';
import { Pool } from 'pg';

export const API_URL = process.env.API_URL || 'http://localhost:8080';
export const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
/** Mesmo segredo que `internal-endpoints.test.ts` usa contra a stack (docker-compose.test.yml). */
export const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';
export const ATTENDANCE_STUB_URL = process.env.ATTENDANCE_STUB_URL || 'http://localhost:59070';

/** Cliente axios que nunca lança por status: a asserção é do teste. */
export function clienteApi(): AxiosInstance {
  return axios.create({ baseURL: API_URL, validateStatus: () => true });
}

export function novoPool(): Pool {
  return new Pool({ connectionString: DATABASE_URL });
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUID que nunca existe no banco de teste (versão 4 válida, sufixo fixo). */
export const UUID_INEXISTENTE = '00000000-0000-4000-8000-00000000dead';

export const headersInternos = { 'X-Internal-Secret': INTERNAL_SECRET };

/** Semeia um papel de chat sintético. `keyword` varia por arquivo (os testes asseveram `matchKeywords`); `ativo` por padrão true. */
export async function semearPapel(pool: Pool, code: string, keyword: string, ativo = true): Promise<void> {
  await pool.query(
    `INSERT INTO patient_chat_roles (code, label_es, label_pt_br, is_exclusive, display_order, is_active, match_keywords)
     VALUES ($1, 'Rol sintetico', 'Papel sintetico', true, 9000, $2, ARRAY[$3]::text[])`,
    [code, ativo, keyword],
  );
}

export async function lerPapel(pool: Pool, code: string) {
  return (
    (
      await pool.query(
        `SELECT code, label_es, label_pt_br, is_exclusive, display_order, is_active, match_keywords FROM patient_chat_roles WHERE code = $1`,
        [code],
      )
    ).rows[0] ?? null
  );
}
