/**
 * Migration 605 (normalize_phone_ar tira os MESMOS brancos que o .trim() do JS), contra POSTGRES REAL, como `enlite_app` SEM superuser
 * (o runner de prd roda como enlite_app; o CI como superuser). Mesmo molde do Migration603NormalizePhoneInternacional.e2e.test.ts.
 * Só telefones sintéticos; nenhum canal real. A função "antiga" vem do próprio arquivo 603 (btrim).
 */
import fs from 'fs';
import path from 'path';
import { Pool, PoolClient } from 'pg';
import { novaFicha, gravarVerificacao } from './helpers/phoneVerificationFixtures';
import { normalizePhoneAR } from '../../src/shared/utils/phoneNormalization';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const DIR = path.join(__dirname, '..', '..', 'migrations');
const SQL_603 = fs.readFileSync(path.join(DIR, '603_normalize_phone_internacional.sql'), 'utf8');
const SQL_605 = fs.readFileSync(path.join(DIR, '605_normalize_phone_trim_igual_ts.sql'), 'utf8');
const SQL_ROLLBACK_605 = fs.readFileSync(path.join(DIR, 'pending', 'ROLLBACK_605_normalize_phone_trim_igual_ts.sql'), 'utf8');

// Conjunto do String.prototype.trim (ECMA-262: WhiteSpace + LineTerminator), 25 code points — escrito À MÃO; o teste (b) o confere contra o motor JS.
const BRANCOS_JS = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];
// Parecem branco mas o JS NÃO trata como branco: NÃO podem ser removidos pelo SQL.
const QUASE_BRANCOS = [0x85, 0xad, 0x180e, 0x200b, 0x200c, 0x200d, 0x2060, 0x1c, 0x1d, 0x1e, 0x1f];
const hex = (c: number) => `U+${c.toString(16).toUpperCase().padStart(4, '0')}`;

describe('migration 605 — normalize_phone_ar com brancos do JS (como enlite_app, sem superuser)', () => {
  let pool: Pool;
  const ids: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await aplica(pool, SQL_605);
  });
  afterAll(async () => { await pool.end(); });
  afterEach(async () => {
    if (ids.length) await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ids.splice(0)]);
    await aplica(pool, SQL_605); // todo teste termina com a função NOVA instalada
  });

  async function aplica(db: Pool | PoolClient, sql: string): Promise<void> {
    // como o runner (scripts/run-migrations-docker.js): BEGIN; sql; COMMIT
    const c = 'connect' in db ? await db.connect() : db;
    try {
      await c.query('BEGIN');
      await c.query(sql);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      if ('connect' in db) (c as PoolClient).release();
    }
  }
  const sqlNorm = async (x: string | null): Promise<string | null> =>
    (await pool.query<{ n: string | null }>(`SELECT normalize_phone_ar($1) AS n`, [x])).rows[0].n;
  const ficha = async (phone: string): Promise<string> => { const w = await novaFicha(pool, { phone }); ids.push(w.id); return w.id; };
  const col = async (id: string) =>
    (await pool.query<{ n: string | null; v: boolean; u: Date }>(
      `SELECT phone_normalized AS n, public.fn_worker_phone_is_verified(w) AS v, updated_at AS u FROM workers w WHERE id = $1`, [id])).rows[0];
  const volta603 = () => aplica(pool, SQL_603);
  const trgLigado = async () =>
    (await pool.query(`SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'workers'::regclass AND tgname = 'update_workers_updated_at'`)).rows[0].tgenabled;

  it('roda como enlite_app sem superuser', async () => {
    const r = (await pool.query<{ u: string; s: boolean; o: string }>(
      `SELECT current_user::text AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS s,
              (SELECT proowner::regrole::text FROM pg_proc WHERE proname = 'normalize_phone_ar') AS o`)).rows[0];
    console.log(`SELECT current_user → ${r.u}; SELECT rolsuper → ${r.s ? 't' : 'f'}; dono da função → ${r.o}`);
    if (r.u === 'enlite_app') expect(r).toEqual({ u: 'enlite_app', s: false, o: 'enlite_app' });
    else expect(r.s).toBe(true); // fora do enlite_app o executor É superuser (CI); outro role sem superuser = URL errada
  });

  it('(a) linha gravada pela função da 603 (btrim) é realinhada pela 605; vizinha AR não muda; updated_at intacto; gatilho volta ligado', async () => {
    await volta603();
    const estr = await ficha('\t+6421234567');
    const ar = await ficha('+5491155550121');
    expect((await col(estr)).n).toBe('5496421234567'); // o desvio que a 605 conserta (btrim não tira TAB)
    const antes = await col(ar);
    const uEstr = (await col(estr)).u;

    await aplica(pool, SQL_605);

    expect((await col(estr)).n).toBe('6421234567');
    const depois = await col(ar);
    expect(depois.n).toBe(antes.n);
    expect(depois.u).toEqual(antes.u);
    expect((await col(estr)).u).toEqual(uEstr); // realinhar derivado não é edição da ficha
    expect(await trgLigado()).toBe('O');
  });

  it('(b) o conjunto de brancos que o SQL remove É EXATAMENTE o do .trim() do JS (varre U+0001..U+10FFFF no Postgres)', async () => {
    const js: number[] = [];
    for (let c = 1; c <= 0x10ffff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      if (String.fromCodePoint(c).trim() === '') js.push(c);
    }
    expect(js).toEqual(BRANCOS_JS); // o literal à mão confere com o motor; 25 code points
    expect(js.length).toBe(25);

    // chr(c) || '+6421234567': se o SQL tira o branco, o '+' vale → '6421234567'; se não, vira 10 dígitos legados → '5496421234567'.
    // c = 43 é o próprio '+' ('++…' começa com '+', não prova nada sobre branco) e fica de fora; o JS também não o tem na lista.
    const { rows } = await pool.query<{ c: number }>(
      `SELECT c FROM generate_series(1, 1114111) AS c
        WHERE (c NOT BETWEEN 55296 AND 57343) AND c <> 43 AND normalize_phone_ar(chr(c) || '+6421234567') = '6421234567' ORDER BY c`);
    expect(rows.map((r) => r.c)).toEqual(js);
  });

  it('(c) tabela TS × SQL: mesma entrada → mesma saída (cada branco antes/depois do +, quase-brancos, bordas)', async () => {
    const entradas: string[] = [];
    for (const c of BRANCOS_JS) {
      const b = String.fromCodePoint(c);
      entradas.push(`${b}+6421234567`, `${b}${b}+6421234567`, `${b}+54 9 11 5526-1243`, `+6421234567${b}`, `+${b}6421234567`, `${b}6421234567`, b);
    }
    for (const c of QUASE_BRANCOS) entradas.push(`${String.fromCodePoint(c)}+6421234567`);
    entradas.push('+6421234567', ' +6421234567', '5491155550100', '+5491155550100', '1155550100', '+5511555550100', '', '+', '\t+', 'abc');
    const divergentes: string[] = [];
    for (const x of entradas) {
      const sql = (await sqlNorm(x)) ?? ''; // SQL devolve NULL onde o TS devolve ''
      if (normalizePhoneAR(x) !== sql) divergentes.push(`${JSON.stringify(x)} TS=${normalizePhoneAR(x)} SQL=${sql}`);
    }
    expect(divergentes).toEqual([]);
    expect(entradas.length).toBe(BRANCOS_JS.length * 7 + QUASE_BRANCOS.length + 10);
    // pontos fixos: o desvio do achado 13 e o contraste com quase-branco
    expect(await sqlNorm('\t+6421234567')).toBe('6421234567');
    expect(await sqlNorm('\u00a0+6421234567')).toBe('6421234567');
    expect(await sqlNorm('\u0085+6421234567')).toBe('5496421234567'); // NEL não é branco no JS
    expect(await sqlNorm('\u200b+6421234567')).toBe('5496421234567'); // ZWSP não é branco no JS
    expect(await sqlNorm('6421234567')).toBe('5496421234567'); // legado sem '+': intacto
    expect(QUASE_BRANCOS.map(hex).length).toBe(11);
  });

  it('(d) ficha VERIFICADA divergente: a 605 lança e NENHUMA linha muda (nem a função)', async () => {
    await volta603();
    const ver = await ficha('\t+6421234567');
    const nao = await ficha('\u00a0+3581234567'); // também divergente, não verificada
    await gravarVerificacao(pool, ver);
    const antes = [await col(ver), await col(nao)];
    expect(antes.map((r) => r.v)).toEqual([true, false]);
    expect(antes.map((r) => r.n)).toEqual(['5496421234567', '5493581234567']);

    await expect(aplica(pool, SQL_605)).rejects.toThrow(/migration 605 abortada: 1 ficha/);

    expect([await col(ver), await col(nao)]).toEqual(antes);
    expect(await sqlNorm('\t+6421234567')).toBe('5496421234567'); // a função da 603 continua (tudo no mesmo BEGIN/ROLLBACK)
    expect(await trgLigado()).toBe('O');
  });

  it('(e) fichas verificadas que a 605 não afeta (AR, BR, +, com espaço comum) continuam verificadas e iguais', async () => {
    await volta603();
    const fs_ = [await ficha('5491155550122'), await ficha('5561999990003'), await ficha('+5491155550123'), await ficha(' +6421234999')];
    for (const id of fs_) await gravarVerificacao(pool, id);
    const antes = await Promise.all(fs_.map(col));
    expect(antes.map((r) => r.v)).toEqual([true, true, true, true]);

    await aplica(pool, SQL_605);

    const depois = await Promise.all(fs_.map(col));
    expect(depois.map((r) => r.v)).toEqual([true, true, true, true]);
    expect(depois.map((r) => r.n)).toEqual(antes.map((r) => r.n));
  });

  it('(f) duas execuções seguidas sem erro, sem mudar nada', async () => {
    const id = await ficha('\t+6421234567');
    await aplica(pool, SQL_605);
    const um = await col(id);
    await aplica(pool, SQL_605);
    expect(await col(id)).toEqual(um);
    expect(um.n).toBe('6421234567');
  });

  it('(g) rollback documentado devolve a função da 603 e realinha; 605 reaplicada conserta de novo', async () => {
    const id = await ficha('\t+6421234567');
    expect((await col(id)).n).toBe('6421234567');
    await aplica(pool, SQL_ROLLBACK_605);
    expect((await col(id)).n).toBe('5496421234567');
    expect(await sqlNorm('\t+6421234567')).toBe('5496421234567');
    expect(await trgLigado()).toBe('O');
    await aplica(pool, SQL_605);
    expect((await col(id)).n).toBe('6421234567');
  });

  it('(h) sem GRANT/REVOKE/DROP: o arquivo não os contém e as ACLs de workers e da função não mudam', async () => {
    expect(SQL_605.split('\n').filter((l) => /^\s*(GRANT|REVOKE|DROP)\b/i.test(l))).toEqual([]);
    const acl = async () => (await pool.query(
      `SELECT (SELECT relacl::text FROM pg_class WHERE relname = 'workers' AND relkind = 'r') AS t,
              (SELECT proacl::text FROM pg_proc WHERE proname = 'normalize_phone_ar') AS f`)).rows[0];
    const antes = await acl();
    await aplica(pool, SQL_605);
    expect(await acl()).toEqual(antes);
  });
});
