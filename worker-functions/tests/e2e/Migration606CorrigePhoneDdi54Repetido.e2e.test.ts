/**
 * Migration 606 (corrige workers.phone gravado com DDI 54 repetido), contra POSTGRES REAL, como `enlite_app` SEM superuser
 * (o runner de prd roda como enlite_app; o CI como superuser — com o DATABASE_URL do enlite_app o 1º teste prova o role).
 * Cada caso roda numa transação que termina em ROLLBACK: nada persiste. Só telefones sintéticos; nenhum canal real.
 * Molde: Migration603NormalizePhoneInternacional.e2e.test.ts.
 */
import fs from 'fs';
import path from 'path';
import { Pool, PoolClient } from 'pg';
import { novaFicha, gravarVerificacao } from './helpers/phoneVerificationFixtures';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const DIR = path.join(__dirname, '..', '..', 'migrations');
const SQL_606 = fs.readFileSync(path.join(DIR, '606_corrige_phone_ddi_54_repetido.sql'), 'utf8');
const SQL_MEDICAO = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'medicao-606-ddi-repetido.sql'), 'utf8');

let seq = 0;
/** 8 dígitos sintéticos únicos por uso (idx_workers_phone_unique): o resto do nacional depois da área. */
const cauda = (): string => `${String(Date.now() % 100000).padStart(5, '0')}${String(seq++ % 1000).padStart(3, '0')}`;

describe('migration 606 — DDI 54 repetido em workers.phone (como enlite_app, sem superuser)', () => {
  let pool: Pool;
  let db: PoolClient;
  let notices: string[];

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool.end(); });
  beforeEach(async () => {
    db = await pool.connect();
    notices = [];
    db.on('notice', (n) => notices.push(n.message ?? ''));
    await db.query('BEGIN');
  });
  afterEach(async () => {
    await db.query('ROLLBACK');
    db.removeAllListeners('notice');
    db.release();
  });

  // updated_at nasce velho (2020): só assim "o gatilho de updated_at ficou desligado no UPDATE" é mensurável dentro de uma transação (now() é fixo nela)
  const ficha = async (phone: string): Promise<string> => {
    const { id } = await novaFicha(db, { phone });
    await db.query('ALTER TABLE workers DISABLE TRIGGER update_workers_updated_at');
    await db.query(`UPDATE workers SET updated_at = '2020-01-01T00:00:00Z' WHERE id = $1`, [id]);
    await db.query('ALTER TABLE workers ENABLE TRIGGER update_workers_updated_at');
    return id;
  };
  const lin = async (id: string) =>
    (await db.query<{ phone: string; n: string | null; u: Date; mesclada: boolean }>(
      `SELECT phone, phone_normalized AS n, updated_at AS u, merged_into_id IS NOT NULL AS mesclada FROM workers WHERE id = $1`, [id])).rows[0];
  const linhas = async (ids: string[]) => { const out = []; for (const i of ids) out.push(await lin(i)); return out; };
  const roda = async (): Promise<void> => { notices = []; await db.query(SQL_606); };
  /** Lê um contador do NOTICE (sem telefone nenhum). */
  const conta = (campo: string): number => Number((/migration 606: (.*)/.exec(notices.join('\n'))![1].match(new RegExp(`${campo}=(\\d+)`)))![1]);

  it('roda como enlite_app sem superuser', async () => {
    const r = (await db.query<{ u: string; s: boolean; o: string }>(
      `SELECT current_user::text AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS s,
              (SELECT relowner::regrole::text FROM pg_class WHERE relname = 'workers' AND relkind = 'r') AS o`)).rows[0];
    console.log(`SELECT current_user → ${r.u}; SELECT rolsuper → ${r.s ? 't' : 'f'}; dono de workers → ${r.o}`);
    if (r.u === 'enlite_app') expect(r).toEqual({ u: 'enlite_app', s: false, o: 'enlite_app' });
    else expect(r.s).toBe(true); // CI: superuser; outro role sem superuser = URL errada
  });

  it('(a) cada padrão corrige, e o resultado é o que o código grava para AR (13 dígitos 549 + nacional)', async () => {
    const c = cauda(); // 8 dígitos únicos deste caso
    const nac = (area: string, k: number) => `${area}${c}`.slice(0, 9) + String(k); // nacional de 10 dígitos, único por k
    const entradas: Array<[string, string, string]> = [
      // [padrão, entrada fictícia (o que está gravado hoje), saída esperada]
      ['549+54+nacional BA', `54954${nac('11', 0)}`, `549${nac('11', 0)}`],
      ['549+54+nacional interior 2x', `54954${nac('26', 1)}`, `549${nac('26', 1)}`],
      ['549+54+nacional interior 3x', `54954${nac('35', 2)}`, `549${nac('35', 2)}`],
      ['549+54+nacional com + e espaços', `+54 9 54 11 ${nac('11', 3).slice(2)}`, `549${nac('11', 3)}`],
      ['5454+nacional (sem o 9)', `5454${nac('11', 4)}`, `549${nac('11', 4)}`],
      ['5454+9+nacional', `54549${nac('11', 5)}`, `549${nac('11', 5)}`],
      ['549549+nacional', `549549${nac('11', 6)}`, `549${nac('11', 6)}`],
    ];
    const ids: string[] = [];
    for (const [, ent] of entradas) ids.push(await ficha(ent));
    const antes = await linhas(ids);

    await roda();

    const depois = await linhas(ids);
    console.log('REGRA (padrão | entrada fictícia → saída):\n' + entradas.map(([d, e], i) => `  ${d.padEnd(34)} ${e.padEnd(26)} → ${depois[i].phone}`).join('\n'));
    expect(depois.map((l) => l.phone)).toEqual(entradas.map((e) => e[2]));
    expect(depois.map((l) => l.n)).toEqual(entradas.map((e) => e[2])); // coluna gerada recalculada
    expect(depois.map((l) => l.u)).toEqual(antes.map((l) => l.u)); // corrigir o defeito não é edição da ficha
    expect(conta('corrigidas')).toBeGreaterThanOrEqual(entradas.length);
    const trg = await db.query(`SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'workers'::regclass AND tgname = 'update_workers_updated_at'`);
    expect(trg.rows[0].tgenabled).toBe('O'); // gatilho de volta ligado
  });

  it('(b) resultado inválido: NÃO toca a linha e conta', async () => {
    const c = cauda();
    const invalidos = [
      `54954${'5'}${c.slice(0, 9)}`,        // 549 + 54 + nacional de área 5x
      `5454${'5'}${c.slice(0, 9)}`,         // 5454 + nacional de área 5x
      `54954${c.slice(0, 7)}`,              // curto demais depois de corrigir
      `54954${'11'}${c}${c.slice(0, 3)}`,   // longo demais depois de corrigir
      `549549${'01'}${c.slice(0, 8)}`,      // área 0x
    ];
    const ids: string[] = [];
    for (let i = 0; i < invalidos.length; i++) ids.push(await ficha(invalidos[i].slice(0, -1) + String(i)));
    const antes = await linhas(ids);

    await roda();

    expect(await linhas(ids)).toEqual(antes);
    expect(conta('puladas_invalido')).toBeGreaterThanOrEqual(invalidos.length);
  });

  it('(c) colisão: destino já é de OUTRA ficha (viva, mesma normalização, mesclada ou entre as próprias candidatas) → NÃO toca e conta', async () => {
    const c = cauda();
    const nac = (k: number) => `11${c.slice(0, 7)}${k}`; // 10 dígitos
    // 1) destino = phone bruto de outra ficha viva
    const dono1 = await ficha(`549${nac(1)}`);
    const cand1 = await ficha(`54954${nac(1)}`);
    // 2) destino = mesma phone_normalized de outra viva, só que gravada com '+'
    const dono2 = await ficha(`+549${nac(2)}`);
    const cand2 = await ficha(`5454${nac(2)}`);
    // 3) destino = phone bruto de uma ficha MESCLADA (idx_workers_phone_unique vale para todas)
    const dono3 = await ficha(`549${nac(3)}`);
    await db.query(`UPDATE workers SET merged_into_id = $2 WHERE id = $1`, [dono3, dono1]);
    const cand3 = await ficha(`549549${nac(3)}`);
    // 4) duas candidatas para o MESMO destino: uma é corrigida, a outra fica
    const ca = await ficha(`54954${nac(4)}`);
    const cb = await ficha(`549549${nac(4)}`);
    const antesDonos = await linhas([dono1, dono2, dono3]);
    const antesCands = await linhas([cand1, cand2, cand3]);

    await roda();

    expect(await linhas([cand1, cand2, cand3])).toEqual(antesCands);
    expect(await linhas([dono1, dono2, dono3])).toEqual(antesDonos);
    expect(conta('puladas_colisao_phone_exato')).toBeGreaterThanOrEqual(2); // cand1 e cand3 (+ a 2ª do par, se a ordem a pegar)
    expect(conta('puladas_colisao_ficha_viva')).toBeGreaterThanOrEqual(1); // cand2
    const [la, lb] = await linhas([ca, cb]);
    expect([la.phone, lb.phone].filter((p) => p === `549${nac(4)}`)).toHaveLength(1);
    expect([la.phone, lb.phone].filter((p) => p !== `549${nac(4)}`)).toHaveLength(1);
  });

  it('(d) ficha VERIFICADA com o padrão: a 606 lança e NENHUMA linha muda', async () => {
    const c = cauda();
    const ver = await ficha(`54954${'11'}${c.slice(0, 7)}1`);
    const nao = await ficha(`5454${'11'}${c.slice(0, 7)}2`);
    await gravarVerificacao(db, ver);
    const antes = await linhas([ver, nao]);

    await db.query('SAVEPOINT s');
    await expect(roda()).rejects.toThrow(/migration 606 abortada: 1 ficha\(s\) VERIFICADA/);
    await db.query('ROLLBACK TO SAVEPOINT s');

    expect(await linhas([ver, nao])).toEqual(antes);
    const trg = await db.query(`SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'workers'::regclass AND tgname = 'update_workers_updated_at'`);
    expect(trg.rows[0].tgenabled).toBe('O');
  });

  it('(e) idempotente: a 2ª execução corrige 0 linhas e não muda nada', async () => {
    const c = cauda();
    const id = await ficha(`54954${'11'}${c.slice(0, 7)}3`);
    await roda();
    expect(conta('corrigidas')).toBeGreaterThanOrEqual(1);
    const um = await lin(id);
    expect(um.phone).toBe(`549${'11'}${c.slice(0, 7)}3`);

    await roda();

    expect(conta('corrigidas')).toBe(0);
    expect(await lin(id)).toEqual(um);
  });

  it('(f) AR válido existente (e estrangeiro/BR/legado) NÃO muda; ficha mesclada com o padrão também não', async () => {
    const c = cauda();
    const bons = [`549${'11'}${c.slice(0, 7)}4`, `+549${'11'}${c.slice(0, 7)}5`, `${'11'}${c.slice(0, 7)}6`, `54${'11'}${c.slice(0, 7)}7`,
      `549${'26'}${c.slice(0, 7)}8`, `+64${c.slice(0, 8)}`, `55619${c.slice(0, 8)}`];
    const ids: string[] = [];
    for (const p of bons) ids.push(await ficha(p));
    const mesclada = await ficha(`54954${'11'}${c.slice(0, 7)}9`);
    await db.query(`UPDATE workers SET merged_into_id = $2 WHERE id = $1`, [mesclada, ids[0]]);
    const viva = await ficha(`549549${'11'}${c.slice(0, 7)}8`); // candidata viva: faz a migration entrar no loop
    const antes = await linhas([...ids, mesclada]);

    await roda();

    expect(await linhas([...ids, mesclada])).toEqual(antes);
    expect((await lin(viva)).phone).toBe(`549${'11'}${c.slice(0, 7)}8`);
    expect(conta('ignoradas_mescladas')).toBeGreaterThanOrEqual(1);
  });

  it('(g) o NOTICE traz só contagens (nenhum telefone) e o arquivo não tem GRANT/REVOKE/DROP', async () => {
    const c = cauda();
    await ficha(`54954${'11'}${c.slice(0, 7)}0`);
    await roda();
    const msg = notices.join('\n');
    expect(msg).toMatch(/migration 606: candidatas=\d+ corrigidas=\d+ puladas_invalido=\d+/);
    expect(msg).not.toMatch(/\d{9,}/); // nenhuma sequência de telefone
    expect(SQL_606.split('\n').filter((l) => /^\s*(GRANT|REVOKE|DROP)\b/i.test(l))).toEqual([]);
  });

  it('(h) scripts/medicao-606-ddi-repetido.sql: só leitura, e as contagens batem com o que a migration faz', async () => {
    // só leitura: BEGIN READ ONLY ... ROLLBACK e nenhum comando de escrita fora de comentário
    const codigo = SQL_MEDICAO.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
    expect(codigo).toMatch(/BEGIN READ ONLY;/);
    expect(codigo).toMatch(/ROLLBACK;\s*$/);
    expect(codigo).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|CREATE|GRANT|REVOKE)\b/i);
    const stmt = SQL_MEDICAO.slice(SQL_MEDICAO.indexOf('WITH cand'), SQL_MEDICAO.indexOf('FROM cls;') + 'FROM cls;'.length);
    const mede = async () => Object.fromEntries(Object.entries((await db.query(stmt)).rows[0]).map(([k, v]) => [k, Number(v)])) as Record<string, number>;

    const base = await mede(); // o banco de teste pode ter outras fichas: tudo é por diferença
    const c = cauda();
    const nac = (k: number) => `11${c.slice(0, 7)}${k}`;
    await ficha(`54954${nac(1)}`); await ficha(`5454${nac(2)}`);          // 2 corrigíveis
    await ficha(`549549${nac(3)}`); await ficha(`549${nac(3)}`);          // 1 colisão com phone bruto (a 2ª é a dona)
    await ficha(`54954${nac(4)}`); await ficha(`+549${nac(4)}`);          // 1 colisão com ficha viva (mesma phone_normalized)
    await ficha(`5454${'5'}${c.slice(0, 8)}`);                            // 1 inválida (área 5x)
    const mesc = await ficha(`54954${nac(5)}`);
    await db.query(`UPDATE workers SET merged_into_id = (SELECT id FROM workers WHERE phone = $2) WHERE id = $1`, [mesc, `549${nac(3)}`]); // 1 mesclada
    await ficha(`5491${c.slice(0, 7)}6`);                                  // AR boa: não conta

    const dep = await mede();
    const d = (k: string) => dep[k] - base[k];
    expect({ vivas: d('vivas'), invalidas: d('puladas_invalido'), colPhone: d('puladas_colisao_phone_exato'), colViva: d('puladas_colisao_ficha_viva'),
      mescladas: d('ignoradas_mescladas'), corrigiveis: d('corrigiveis_maximo'), verificadas: d('verificadas_aborta_se_maior_que_0') })
      .toEqual({ vivas: 5, invalidas: 1, colPhone: 1, colViva: 1, mescladas: 1, corrigiveis: 2, verificadas: 0 });

    await roda(); // a migration corrige exatamente o que a medição previu
    expect(conta('corrigidas') - base['corrigiveis_maximo']).toBe(d('corrigiveis_maximo'));
    expect((await mede())['corrigiveis_maximo']).toBe(0); // depois: nada a corrigir
  });
});
