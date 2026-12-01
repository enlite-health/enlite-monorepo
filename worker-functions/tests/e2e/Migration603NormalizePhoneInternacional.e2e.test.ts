/**
 * T-EP-21 — migration 603 (normalize_phone_ar aceita '+'), contra POSTGRES REAL, como `enlite_app` SEM superuser
 * (o runner de prd roda como enlite_app; o CI como superuser — um REVOKE/ALTER que só passa como superuser só quebra em prd).
 * Com o DATABASE_URL do enlite_app (local/prd) o 1º teste prova current_user e rolsuper = false; no CI (superuser) ele só confere o executor.
 * Só telefones sintéticos; nenhum canal real. A função "antiga" vem do ROLLBACK_603 (corpo da 219).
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
const SQL_ROLLBACK = fs.readFileSync(path.join(DIR, 'pending', 'ROLLBACK_603_normalize_phone_internacional.sql'), 'utf8');

// Bloco `servidor` dos vetores (evidencias/vetores-celular.tsv) + as formas reais de verificado (13/12/11/10 AR, com '+', com espaços, BR) + bordas.
const ENTRADAS_SERVIDOR = [
  '+5491155550100', '5491155550100', '1155550100', '+541155550100', '+5561999990001', '+14155550100', '+59891555010',
  '+6421234567', '+3581234567', '+34612555010', '6421234567', '59891555010', '+999123456789', '+5511555550100',
  '+549115555010099', '+64212', '+88216123456',
];
const FORMAS_REAIS = [
  '5491151265663', '541151265663', '54111265663', '1151265663', '+5491155261243', '+54 9 11 5526-1243', '549 11 5526 1243',
  '5561999990001', '+55 61 99999-0001', '55611999990001',
];
const BORDAS = ['', '   ', '+', '+ ', 'abc', ' +6421234567', '+ 64 21 234 567', '++6421234567', '+0123456789', '6421234567 +', '+54', '+5'];

describe('migration 603 — normalize_phone_ar com "+" (como enlite_app, sem superuser)', () => {
  let pool: Pool;
  const ids: string[] = [];

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool.end(); });
  afterEach(async () => {
    if (ids.length) await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ids.splice(0)]);
    await aplica(pool, SQL_603); // todo teste termina com a função NOVA instalada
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
  const volta219 = () => aplica(pool, SQL_ROLLBACK);

  it('roda como enlite_app sem superuser', async () => {
    const r = (await pool.query<{ u: string; s: boolean; o: string }>(
      `SELECT current_user::text AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS s,
              (SELECT proowner::regrole::text FROM pg_proc WHERE proname = 'normalize_phone_ar') AS o`)).rows[0];
    console.log(`SELECT current_user → ${r.u}; SELECT rolsuper → ${r.s ? 't' : 'f'}; dono da função → ${r.o}`);
    // O CI roda como superuser (enlite_admin): lá a prova de role não existe, só o local/prd com DATABASE_URL do enlite_app a faz.
    if (r.u === 'enlite_app') expect(r).toEqual({ u: 'enlite_app', s: false, o: 'enlite_app' });
    else expect(r.s).toBe(true); // fora do enlite_app o executor É superuser (CI); outro role sem superuser = URL errada
  });

  it('(a) linha gravada pela função ANTIGA é realinhada pela 603; a vizinha AR não muda; updated_at intacto; gatilho volta ligado', async () => {
    await volta219();
    const estr = await ficha('+6421234567');
    const ar = await ficha('+5491155550111');
    expect((await col(estr)).n).toBe('5496421234567'); // a corrupção que a 603 conserta
    const antes = await col(ar);
    const uEstr = (await col(estr)).u;

    await aplica(pool, SQL_603);

    expect((await col(estr)).n).toBe('6421234567'); // UPDATE … SET phone = phone recalculou a coluna gerada
    const depois = await col(ar);
    expect(depois.n).toBe(antes.n);
    expect(depois.u).toEqual(antes.u);
    expect((await col(estr)).u).toEqual(uEstr); // realinhar derivado não é edição da ficha
    const trg = await pool.query(`SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'workers'::regclass AND tgname = 'update_workers_updated_at'`);
    expect(trg.rows[0].tgenabled).toBe('O');
    expect(await sqlNorm('+6421234567')).toBe('6421234567');
    expect(await sqlNorm('6421234567')).toBe('5496421234567'); // legado intacto
  });

  it('(b) espelho: normalizePhoneAR (TS) = normalize_phone_ar (SQL) em TODA entrada', async () => {
    const todas = [...ENTRADAS_SERVIDOR, ...FORMAS_REAIS, ...BORDAS];
    const divergentes: string[] = [];
    for (const x of todas) {
      const sql = (await sqlNorm(x)) ?? ''; // SQL devolve NULL onde o TS devolve ''
      if (normalizePhoneAR(x) !== sql) divergentes.push(`${JSON.stringify(x)} TS=${normalizePhoneAR(x)} SQL=${sql}`);
    }
    expect(divergentes).toEqual([]);
    expect(todas.length).toBe(ENTRADAS_SERVIDOR.length + FORMAS_REAIS.length + BORDAS.length);
    expect(ENTRADAS_SERVIDOR.length).toBe(17);
    expect(await sqlNorm(null)).toBeNull();
  });

  it('(c) fichas verificadas AR e BR continuam verificadas depois da 603', async () => {
    await volta219();
    const ar = await ficha('5491155550112');
    const br = await ficha('5561999990002');
    const arMais = await ficha('+5491155550113');
    for (const id of [ar, br, arMais]) await gravarVerificacao(pool, id);
    const antes = [await col(ar), await col(br), await col(arMais)];
    expect(antes.map((r) => r.v)).toEqual([true, true, true]);

    await aplica(pool, SQL_603);

    const depois = [await col(ar), await col(br), await col(arMais)];
    expect(depois.map((r) => r.v)).toEqual([true, true, true]);
    expect(depois.map((r) => r.n)).toEqual(antes.map((r) => r.n));
  });

  it('(d) ficha VERIFICADA divergente: a 603 lança e NENHUMA linha muda (nem a função)', async () => {
    await volta219();
    const ver = await ficha('+6421234567');
    const nao = await ficha('+3581234567'); // também divergente (10 dígitos), não verificada
    await gravarVerificacao(pool, ver);
    const antes = [await col(ver), await col(nao)];
    expect(antes.map((r) => r.v)).toEqual([true, false]);
    expect(antes.map((r) => r.n)).toEqual(['5496421234567', '5493581234567']);

    await expect(aplica(pool, SQL_603)).rejects.toThrow(/migration 603 abortada: 1 ficha/);

    const depois = [await col(ver), await col(nao)];
    expect(depois).toEqual(antes);
    expect(await sqlNorm('+6421234567')).toBe('5496421234567'); // a função antiga continua (tudo no mesmo BEGIN/ROLLBACK)
    const trg = await pool.query(`SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'workers'::regclass AND tgname = 'update_workers_updated_at'`);
    expect(trg.rows[0].tgenabled).toBe('O');
  });

  it('(e) +6421234567 duplicado é barrado por idx_workers_phone_unique; 6421234567 e +6421234567 coexistem, inclusive verificados', async () => {
    const a = await ficha('+6421234567');
    await expect(novaFicha(pool, { phone: '+6421234567' })).rejects.toThrow(/idx_workers_phone_unique/);
    const b = await ficha('6421234567'); // legado → 549… ; estrangeiro → 6421234567: números normalizados diferentes
    expect((await col(a)).n).toBe('6421234567');
    expect((await col(b)).n).toBe('5496421234567');
    await gravarVerificacao(pool, a);
    await gravarVerificacao(pool, b);
    expect((await col(a)).v).toBe(true);
    expect((await col(b)).v).toBe(true);
  });

  it('(f) duas execuções seguidas sem erro, sem mudar nada', async () => {
    const id = await ficha('+6421234567');
    await aplica(pool, SQL_603);
    const um = await col(id);
    await aplica(pool, SQL_603);
    expect(await col(id)).toEqual(um);
    expect(um.n).toBe('6421234567');
  });

  it('(g) sem GRANT/REVOKE/DROP: o arquivo não os contém e as ACLs de workers e da função não mudam', async () => {
    expect(SQL_603.split('\n').filter((l) => /^\s*(GRANT|REVOKE|DROP)\b/i.test(l))).toEqual([]);
    const acl = async () => (await pool.query(
      `SELECT (SELECT relacl::text FROM pg_class WHERE relname = 'workers' AND relkind = 'r') AS t,
              (SELECT proacl::text FROM pg_proc WHERE proname = 'normalize_phone_ar') AS f`)).rows[0];
    const antes = await acl();
    await aplica(pool, SQL_603);
    expect(await acl()).toEqual(antes);
  });
});
