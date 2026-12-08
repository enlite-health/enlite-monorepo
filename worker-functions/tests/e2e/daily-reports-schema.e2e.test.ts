/**
 * Spec 092 (F2, T201, CA-2) — migration 590: informe da guarda no BANCO REAL.
 *
 * As 4 inserções/escritas proibidas (CA-2) + o que sustenta DC-6/DC-7:
 *   1. 2º informe da mesma guarda (worker × faixa × dia)            → 23505 daily_reports_guarda_unica
 *   2. resposta com opção de OUTRA escala (FK composta)              → 23503 daily_report_answers_opcao_fk
 *   3. motivo numa opção que não o pede (trigger)                    → 23514 (daily_report_motivo_nao_pedido)
 *   4. UPDATE de informe recebido (trigger de imutabilidade)         → 55000 (também DELETE direto, e nas respostas)
 * + CHECKs (item um, valor um, narrativa 1..8000, count 0..999), nota por join, sinal imediato, trava de opção referenciada da 588 que
 *   AGORA bloqueia (sem resposta → passa; com resposta → 55000), purge do paciente por CASCADE, privilégios (app_runtime: INSERT sim, UPDATE/DELETE não).
 * + 602 (change reporte-diario-pendente-om-cifra, T052): `answer_id`, picks da OM (pai LISTA, opção da mesma versão e item, LISTA exige pick no commit, imutável).
 * Dado 100% sintético; narrativa = `NARRATIVA-ESPIA-092`.
 * Spec 599 (change reporte-diario-pendente-om-cifra, T010): o relato novo é cifrado (`narrative_encrypted`, marcador `CIFRADO-ESPIA`); em claro só o legado.
 */
import { Pool, PoolClient } from 'pg';
import { v4 as uuidv7 } from 'uuid';
import { catalogoItens, inserirPti, semearGuarda, limparGuarda, type CatalogoItens, type Guarda } from './helpers/seedDailyReport092';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = 'e2e092-schema';

describe('590 — informe da guarda: constraints, imutabilidade e privilégios (banco real) @integration', () => {
  let pool: Pool;
  let g: Guarda;
  let cat: CatalogoItens;
  let ptiId: string;

  async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      return await fn(c);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }
  async function falha(c: PoolClient, sql: string, params: unknown[] = []): Promise<{ code?: string; constraint?: string; message?: string }> {
    await c.query('SAVEPOINT s');
    try {
      await c.query(sql, params);
    } catch (err) {
      await c.query('ROLLBACK TO SAVEPOINT s');
      const e = err as { code?: string; constraint?: string; message?: string };
      return { code: e.code, constraint: e.constraint, message: e.message };
    }
    await c.query('RELEASE SAVEPOINT s');
    throw new Error(`esperava falha, mas o SQL passou: ${sql}`);
  }
  /** Linha LEGADA (anterior à 599): só o dono do teste desabilita o trigger, e o ROLLBACK da `tx` o restaura. */
  const legadoLiberado = (c: PoolClient) => c.query(`ALTER TABLE daily_reports DISABLE TRIGGER trg_599_narrative_so_cifrada`);
  const informe = async (c: PoolClient, over: Record<string, unknown> = {}): Promise<string> => {
    const cols: Record<string, unknown> = {
      id: uuidv7(), worker_id: g.workerId, slot_id: g.slotSegId, on_date: g.onDate, pti_version_id: ptiId,
      narrative: null, narrative_encrypted: 'CIFRADO-ESPIA', narrative_source: 'TYPED', device_submitted_at: new Date().toISOString(), app_version: '1.0.0', ...over,
    };
    const keys = Object.keys(cols);
    await c.query(`INSERT INTO daily_reports (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, keys.map((k) => cols[k]));
    return cols.id as string;
  };
  const resposta = (c: PoolClient, reportId: string, over: Record<string, unknown>) => {
    const cols: Record<string, unknown> = { report_id: reportId, objective_id: cat.objSn, scale_code: 'SN', option_code: 'si', ...over };
    const keys = Object.keys(cols);
    return c.query(`INSERT INTO daily_report_answers (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, keys.map((k) => cols[k]));
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
    await limparGuarda(pool, TAG);
    g = await semearGuarda(pool, TAG);
    cat = await catalogoItens(pool);
    ptiId = await inserirPti(pool, { patientId: g.patientId, serviceId: g.serviceId, start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objSn], activityIds: [cat.actSn] });
  });
  afterAll(async () => {
    await limparGuarda(pool, TAG);
    await pool.end();
  });

  it('controle positivo: informe válido com resposta entra (as recusas abaixo são pela regra, não pelo SQL quebrado)', async () => {
    const n = await tx(async (c) => {
      const id = await informe(c);
      await resposta(c, id, {});
      return Number((await c.query(`SELECT count(*) AS n FROM daily_report_answers WHERE report_id = $1`, [id])).rows[0].n);
    });
    expect(n).toBe(1);
  });

  describe('CA-2 — as 4 escritas proibidas', () => {
    it('1. segundo informe da mesma guarda → 23505 (UNIQUE worker × faixa × dia), mesmo com id diferente', async () => {
      const r = await tx(async (c) => {
        await informe(c);
        return falha(c, `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative_encrypted, narrative_source, device_submitted_at, app_version)
                         VALUES ($1, $2, $3, $4, 'CIFRADO-ESPIA', 'TYPED', now(), '1')`, [uuidv7(), g.workerId, g.slotSegId, g.onDate]);
      });
      expect(r).toMatchObject({ code: '23505', constraint: 'daily_reports_guarda_unica' });
    });
    it('2. resposta com opção de OUTRA escala → 23503 (FK composta scale_code, option_code)', async () => {
      const r = await tx(async (c) => {
        const id = await informe(c);
        return falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code) VALUES ($1, $2, 'SN', 'solo')`, [id, cat.objSn]);
      });
      expect(r).toMatchObject({ code: '23503', constraint: 'daily_report_answers_opcao_fk' });
    });
    it('3. motivo numa opção que não o pede → 23514 (trigger); motivo que a escala não tem → 23503', async () => {
      const r = await tx(async (c) => {
        const id = await informe(c);
        return falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code, reason_code) VALUES ($1, $2, 'AUT', 'solo', 'rechazo')`, [id, cat.objAut]);
      });
      expect(r.code).toBe('23514');
      expect(r.message).toMatch(/daily_report_motivo_nao_pedido/);
      const fk = await tx(async (c) => {
        const id = await informe(c);
        return falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code, reason_code) VALUES ($1, $2, 'AUT', 'no_lo_hizo', 'inexistente')`, [id, cat.objAut]);
      });
      expect(fk).toMatchObject({ code: '23503', constraint: 'daily_report_answers_motivo_fk' });
    });
    it('3b. controle positivo do motivo: "no_lo_hizo" com motivo da AUT entra', async () => {
      await expect(tx(async (c) => {
        const id = await informe(c);
        await resposta(c, id, { objective_id: cat.objAut, scale_code: 'AUT', option_code: 'no_lo_hizo', reason_code: 'rechazo' });
      })).resolves.toBeUndefined();
    });
    it('4. UPDATE de informe recebido → 55000; DELETE direto → 55000; idem nas respostas', async () => {
      await tx(async (c) => {
        const id = await informe(c);
        await resposta(c, id, {});
        expect(await falha(c, `UPDATE daily_reports SET app_version = '2' WHERE id = $1`, [id])).toMatchObject({ code: '55000' });
        expect(await falha(c, `DELETE FROM daily_reports WHERE id = $1`, [id])).toMatchObject({ code: '55000' });
        expect(await falha(c, `UPDATE daily_report_answers SET option_code = 'no' WHERE report_id = $1`, [id])).toMatchObject({ code: '55000' });
        expect(await falha(c, `DELETE FROM daily_report_answers WHERE report_id = $1`, [id])).toMatchObject({ code: '55000' });
      });
    });
  });

  describe('599 — relato cifrado por campo (DC-10)', () => {
    it('INSERT com `narrative` em claro → 23514 (trigger trg_599_narrative_so_cifrada); a mensagem não carrega o texto', async () => {
      const r = await tx(async (c) => falha(c, `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative, narrative_source, device_submitted_at, app_version)
        VALUES ($1, $2, $3, $4, 'NARRATIVA-ESPIA-599', 'TYPED', now(), '1')`, [uuidv7(), g.workerId, g.slotSegId, g.onDate]));
      expect(r.code).toBe('23514');
      expect(r.message).toMatch(/daily_report_narrative_em_claro/);
      expect(r.message).not.toMatch(/NARRATIVA-ESPIA-599/);
    });
    it('INSERT com `narrative_encrypted` → ok, e a coluna em claro fica NULL', async () => {
      const row = await tx(async (c) => {
        const id = await informe(c, { narrative_encrypted: 'CIFRADO-ESPIA' });
        return (await c.query(`SELECT narrative, narrative_encrypted FROM daily_reports WHERE id = $1`, [id])).rows[0];
      });
      expect(row).toEqual({ narrative: null, narrative_encrypted: 'CIFRADO-ESPIA' });
    });
    it('os dois nulos → 23514 daily_reports_narrative_um', async () => {
      const r = await tx(async (c) => falha(c, `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative_source, device_submitted_at, app_version)
        VALUES ($1, $2, $3, $4, 'TYPED', now(), '1')`, [uuidv7(), g.workerId, g.slotSegId, g.onDate]));
      expect(r).toMatchObject({ code: '23514', constraint: 'daily_reports_narrative_um' });
    });
    it('os dois preenchidos → falha: pelo trigger e, com o trigger desabilitado, pelo XOR (daily_reports_narrative_um)', async () => {
      const sql = `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative, narrative_encrypted, narrative_source, device_submitted_at, app_version)
        VALUES ($1, $2, $3, $4, 'NARRATIVA-ESPIA-599', 'CIFRADO-ESPIA', 'TYPED', now(), '1')`;
      const comTrigger = await tx(async (c) => falha(c, sql, [uuidv7(), g.workerId, g.slotSegId, g.onDate]));
      expect(comTrigger.code).toBe('23514');
      const soXor = await tx(async (c) => { await legadoLiberado(c); return falha(c, sql, [uuidv7(), g.workerId, g.slotSegId, g.onDate]); });
      expect(soXor).toMatchObject({ code: '23514', constraint: 'daily_reports_narrative_um' });
    });
    it('UPDATE de informe cifrado → 55000 (a imutabilidade da 590 segue valendo)', async () => {
      await tx(async (c) => {
        const id = await informe(c, { narrative_encrypted: 'CIFRADO-ESPIA' });
        expect(await falha(c, `UPDATE daily_reports SET narrative_encrypted = 'OUTRO' WHERE id = $1`, [id])).toMatchObject({ code: '55000' });
      });
    });
    it('linha LEGADA (em claro, XOR satisfeito, trigger desabilitado pelo dono do teste) continua entrando e legível', async () => {
      const row = await tx(async (c) => {
        await legadoLiberado(c);
        const id = await informe(c, { narrative: 'Prueba automática QA, sin datos reales.', narrative_encrypted: null });
        return (await c.query(`SELECT narrative IS NOT NULL AS claro, narrative_encrypted FROM daily_reports WHERE id = $1`, [id])).rows[0];
      });
      expect(row).toEqual({ claro: true, narrative_encrypted: null });
    });
  });

  describe('CHECKs', () => {
    it('narrativa LEGADA (em claro, trigger 599 desabilitado pelo dono do teste) vazia/só espaços e > 8000 → 23514; fonte fora da lista → 23514', async () => {
      const vazia = await tx(async (c) => { await legadoLiberado(c); return falha(c, `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative, narrative_source, device_submitted_at, app_version)
        VALUES ($1, $2, $3, $4, '   ', 'TYPED', now(), '1')`, [uuidv7(), g.workerId, g.slotSegId, g.onDate]); });
      expect(vazia.constraint).toBe('daily_reports_narrative_len');
      const longa = await tx(async (c) => { await legadoLiberado(c); return falha(c, `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative, narrative_source, device_submitted_at, app_version)
        VALUES ($1, $2, $3, $4, repeat('a', 8001), 'TYPED', now(), '1')`, [uuidv7(), g.workerId, g.slotSegId, g.onDate]); });
      expect(longa.constraint).toBe('daily_reports_narrative_len');
      const fonte = await tx(async (c) => falha(c, `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative_encrypted, narrative_source, device_submitted_at, app_version)
        VALUES ($1, $2, $3, $4, 'CIFRADO-ESPIA', 'AUDIO', now(), '1')`, [uuidv7(), g.workerId, g.slotSegId, g.onDate]));
      expect(fonte.constraint).toBe('daily_reports_narrative_source');
      await expect(tx(async (c) => { await legadoLiberado(c); return informe(c, { narrative: 'a'.repeat(8000), narrative_encrypted: null }); })).resolves.toBeDefined();
    });
    it('resposta: item (objetivo XOR atividade), valor (opção XOR contagem) e faixa da contagem', async () => {
      await tx(async (c) => {
        const id = await informe(c);
        expect((await falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, activity_id, scale_code, option_code) VALUES ($1, $2, $3, 'SN', 'si')`, [id, cat.objSn, cat.actSn])).constraint).toBe('daily_report_answers_item_um');
        expect((await falha(c, `INSERT INTO daily_report_answers (report_id, scale_code, option_code) VALUES ($1, 'SN', 'si')`, [id])).constraint).toBe('daily_report_answers_item_um');
        expect((await falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code) VALUES ($1, $2, 'CNT')`, [id, cat.objCnt])).constraint).toBe('daily_report_answers_valor_um');
        expect((await falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code, count_value) VALUES ($1, $2, 'SN', 'si', 1)`, [id, cat.objSn])).constraint).toBe('daily_report_answers_valor_um');
        expect((await falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, count_value) VALUES ($1, $2, 'CNT', 1000)`, [id, cat.objCnt])).constraint).toBe('daily_report_answers_count_faixa');
        expect((await falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, count_value) VALUES ($1, $2, 'CNT', -1)`, [id, cat.objCnt])).constraint).toBe('daily_report_answers_count_faixa');
        await c.query(`INSERT INTO daily_report_answers (report_id, objective_id, scale_code, count_value) VALUES ($1, $2, 'CNT', 999)`, [id, cat.objCnt]);
      });
    });
    it('item repetido no mesmo informe → 23505 (UNIQUE parcial)', async () => {
      const r = await tx(async (c) => {
        const id = await informe(c);
        await resposta(c, id, {});
        return falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code) VALUES ($1, $2, 'SN', 'no')`, [id, cat.objSn]);
      });
      expect(r).toMatchObject({ code: '23505', constraint: 'uq_daily_report_answers_objective' });
    });
  });

  describe('derivados e trava da 588', () => {
    it('nota por join (DC-6): GEN "1" → score 1 + sinal imediato; SN "si" → score NULL e sem sinal (condicional)', async () => {
      const r = await tx(async (c) => {
        const objGen = (await c.query(`SELECT id FROM therapeutic_specific_objectives WHERE daily_scale_code = 'GEN' ORDER BY id LIMIT 1`)).rows[0].id;
        const id = await informe(c);
        await resposta(c, id, { objective_id: objGen, scale_code: 'GEN', option_code: '1' });
        await resposta(c, id, {});
        const scores = (await c.query(`SELECT scale_code, score FROM daily_report_answer_scores WHERE report_id = $1 ORDER BY scale_code`, [id])).rows;
        const sinais = (await c.query(`SELECT scale_code, option_code, alert_text_es FROM daily_report_alert_signals WHERE report_id = $1`, [id])).rows;
        return { scores, sinais };
      });
      expect(r.scores).toEqual([{ scale_code: 'GEN', score: 1 }, { scale_code: 'SN', score: null }]);
      expect(r.sinais).toHaveLength(1);
      expect(r.sinais[0]).toMatchObject({ scale_code: 'GEN', option_code: '1' });
      expect(r.sinais[0].alert_text_es).toBeTruthy();
    });
    it('trava da 588 AGORA bloqueia: sem resposta → UPDATE de score passa; com resposta → 55000 (sabotagem: a resposta é o que liga a trava)', async () => {
      await tx(async (c) => {
        // controle: opção ainda não referenciada por NENHUM informe real do banco de teste (rodamos dentro de ROLLBACK)
        const livre = await c.query(`UPDATE daily_report_scale_options SET score = 7 WHERE scale_code = 'GEN' AND option_code = '5'`);
        expect(livre.rowCount).toBe(1);
        const objGen = (await c.query(`SELECT id FROM therapeutic_specific_objectives WHERE daily_scale_code = 'GEN' ORDER BY id LIMIT 1`)).rows[0].id;
        const id = await informe(c);
        await resposta(c, id, { objective_id: objGen, scale_code: 'GEN', option_code: '5' });
        const travada = await falha(c, `UPDATE daily_report_scale_options SET score = 8 WHERE scale_code = 'GEN' AND option_code = '5'`);
        expect(travada.code).toBe('55000');
        expect(travada.message).toMatch(/daily_report_option_imutavel/);
        // outra opção da mesma escala, sem resposta, segue corrigível
        expect((await c.query(`UPDATE daily_report_scale_options SET score = 9 WHERE scale_code = 'GEN' AND option_code = '4'`)).rowCount).toBe(1);
      });
    });
  });

  describe('601 — lista de sinais da OM por versão do PTI (D842)', () => {
    const sinal = (c: PoolClient, over: Record<string, unknown> = {}) => {
      const cols: Record<string, unknown> = { pti_version_id: ptiId, objective_id: cat.objOm, activity_id: null, position: 1, label_encrypted: 'CIFRADO-ESPIA', ...over };
      const keys = Object.keys(cols);
      return c.query(`INSERT INTO therapeutic_project_om_options (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, keys.map((k) => cols[k]));
    };
    it('a escala OM tem as 2 opções (NINGUNA pos. 1 sem aviso; LISTA pos. 2 com aviso IMMEDIATE)', async () => {
      const { rows } = await pool.query(`SELECT option_code, position, alert_kind FROM daily_report_scale_options WHERE scale_code = 'OM' ORDER BY position`);
      expect(rows).toEqual([
        { option_code: 'NINGUNA', position: 1, alert_kind: null },
        { option_code: 'LISTA', position: 2, alert_kind: 'IMMEDIATE' },
      ]);
    });
    it('controle positivo: sinal de objetivo e sinal de atividade entram; a coluna guarda só o cifrado', async () => {
      const row = await tx(async (c) => {
        await sinal(c);
        await sinal(c, { objective_id: null, activity_id: cat.actSn, position: 1 });
        return (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE label_encrypted = 'CIFRADO-ESPIA')::int AS cifrados FROM therapeutic_project_om_options WHERE pti_version_id = $1`, [ptiId])).rows[0];
      });
      expect(row).toEqual({ n: 2, cifrados: 2 });
    });
    it('CHECK um-item: os dois itens ou nenhum → 23514 therapeutic_project_om_options_item_um', async () => {
      await tx(async (c) => {
        expect(await falha(c, `INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, activity_id, position, label_encrypted) VALUES ($1, $2, $3, 1, 'CIFRADO-ESPIA')`, [ptiId, cat.objOm, cat.actSn]))
          .toMatchObject({ code: '23514', constraint: 'therapeutic_project_om_options_item_um' });
        expect(await falha(c, `INSERT INTO therapeutic_project_om_options (pti_version_id, position, label_encrypted) VALUES ($1, 1, 'CIFRADO-ESPIA')`, [ptiId]))
          .toMatchObject({ code: '23514', constraint: 'therapeutic_project_om_options_item_um' });
      });
    });
    it('label_encrypted NOT NULL → 23502; posição fora de 1..20 → 23514', async () => {
      await tx(async (c) => {
        expect(await falha(c, `INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, position, label_encrypted) VALUES ($1, $2, 1, NULL)`, [ptiId, cat.objOm])).toMatchObject({ code: '23502' });
        expect(await falha(c, `INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, position, label_encrypted) VALUES ($1, $2, 21, 'CIFRADO-ESPIA')`, [ptiId, cat.objOm])).toMatchObject({ code: '23514', constraint: 'therapeutic_project_om_options_position' });
        expect(await falha(c, `INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, position, label_encrypted) VALUES ($1, $2, 0, 'CIFRADO-ESPIA')`, [ptiId, cat.objOm])).toMatchObject({ code: '23514', constraint: 'therapeutic_project_om_options_position' });
      });
    });
    it('posição repetida no mesmo item da mesma versão → 23505 (únicos parciais, objetivo e atividade)', async () => {
      await tx(async (c) => {
        await sinal(c);
        expect(await falha(c, `INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, position, label_encrypted) VALUES ($1, $2, 1, 'OUTRO-ESPIA')`, [ptiId, cat.objOm])).toMatchObject({ code: '23505', constraint: 'uq_tp_om_options_objective' });
        await sinal(c, { objective_id: null, activity_id: cat.actSn, position: 1 });
        expect(await falha(c, `INSERT INTO therapeutic_project_om_options (pti_version_id, activity_id, position, label_encrypted) VALUES ($1, $2, 1, 'OUTRO-ESPIA')`, [ptiId, cat.actSn])).toMatchObject({ code: '23505', constraint: 'uq_tp_om_options_activity' });
        await sinal(c, { position: 2 }); // controle: outra posição do mesmo item entra
      });
    });
    it('UPDATE → 55000 e DELETE direto → 55000 (a lista é imutável como a versão); a mensagem não cita o rótulo', async () => {
      await tx(async (c) => {
        await sinal(c);
        const up = await falha(c, `UPDATE therapeutic_project_om_options SET label_encrypted = 'OUTRO-ESPIA' WHERE pti_version_id = $1`, [ptiId]);
        expect(up.code).toBe('55000');
        expect(up.message).toMatch(/tp_om_option_imutavel/);
        expect(up.message).not.toMatch(/ESPIA/);
        expect((await falha(c, `DELETE FROM therapeutic_project_om_options WHERE pti_version_id = $1`, [ptiId])).code).toBe('55000');
      });
    });
    it('purge do paciente leva a lista por CASCADE (a cadeia quebrada libera o DELETE)', async () => {
      const t3 = `${TAG}-om-purge`;
      await limparGuarda(pool, t3);
      const g3 = await semearGuarda(pool, t3);
      const pti3 = await inserirPti(pool, { patientId: g3.patientId, serviceId: g3.serviceId, start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objOm], activityIds: [cat.actSn] });
      await pool.query(`INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, position, label_encrypted) VALUES ($1, $2, 1, 'CIFRADO-ESPIA')`, [pti3, cat.objOm]);
      await expect(pool.query(`DELETE FROM therapeutic_project_om_options WHERE pti_version_id = $1`, [pti3])).rejects.toMatchObject({ code: '55000' });
      await pool.query(`DELETE FROM patient_itinerary_assignment WHERE slot_id = $1`, [g3.slotSegId]);
      await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id IN (SELECT id FROM job_postings WHERE patient_id = $1)`, [g3.patientId]);
      await pool.query(`DELETE FROM job_postings WHERE patient_id = $1`, [g3.patientId]);
      await pool.query(`DELETE FROM patients WHERE id = $1`, [g3.patientId]);
      const left = await pool.query(`SELECT count(*)::int AS n FROM therapeutic_project_om_options WHERE pti_version_id = $1`, [pti3]);
      expect(left.rows[0].n).toBe(0);
      await limparGuarda(pool, t3);
    });
    it('privilégios: app_system INSERT/SELECT sim, UPDATE/DELETE → 42501; enlite_mcp_ro sem NENHUM privilégio na ACL (controle positivo: app_runtime consta)', async () => {
      await tx(async (c) => {
        await c.query(`SET LOCAL ROLE app_system`);
        await c.query(`SELECT set_config('app.system_context', 'e2e601', true)`);
        await sinal(c);
        expect(Number((await c.query(`SELECT count(*) AS n FROM therapeutic_project_om_options WHERE pti_version_id = $1`, [ptiId])).rows[0].n)).toBe(1);
        expect((await falha(c, `UPDATE therapeutic_project_om_options SET position = 2 WHERE pti_version_id = $1`, [ptiId])).code).toBe('42501');
        expect((await falha(c, `DELETE FROM therapeutic_project_om_options WHERE pti_version_id = $1`, [ptiId])).code).toBe('42501');
      });
      const { rows } = await pool.query<{ acl: string }>(`SELECT relacl::text AS acl FROM pg_class WHERE relname = 'therapeutic_project_om_options'`);
      expect(rows[0].acl).toMatch(/app_runtime=ar\//);
      expect(rows[0].acl).not.toMatch(/enlite_mcp_ro/);
    });
  });

  describe('602 — resposta OM: pai + picks (F4B, DC-8)', () => {
    let ptiOutro: string; // 2ª versão do MESMO paciente/serviço: a opção dela não vale para informe da 1ª
    beforeAll(async () => {
      ptiOutro = await inserirPti(pool, { patientId: g.patientId, serviceId: g.serviceId, start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objSn], activityIds: [cat.actSn], major: 2 });
    });
    /** Opção da lista (fixture de SCHEMA: o escritor real é o da F4A; aqui só importa a forma da linha). Devolve o id. */
    const opcao = async (c: PoolClient, over: Record<string, unknown> = {}): Promise<string> => {
      const cols: Record<string, unknown> = { pti_version_id: ptiId, objective_id: cat.objOm, activity_id: null, position: 1, label_encrypted: 'CIFRADO-ESPIA', ...over };
      const keys = Object.keys(cols);
      return (await c.query(`INSERT INTO therapeutic_project_om_options (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, keys.map((k) => cols[k]))).rows[0].id;
    };
    const respostaOm = async (c: PoolClient, reportId: string, optionCode: 'NINGUNA' | 'LISTA'): Promise<string> =>
      (await c.query(`INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code) VALUES ($1, $2, 'OM', $3) RETURNING answer_id`, [reportId, cat.objOm, optionCode])).rows[0].answer_id;
    const pick = (c: PoolClient, answerId: string, optionId: string) =>
      c.query(`INSERT INTO daily_report_answer_picks (answer_id, om_option_id) VALUES ($1, $2)`, [answerId, optionId]);
    const fechaNoCommit = (c: PoolClient) => c.query(`SET CONSTRAINTS trg_602_lista_exige_pick IMMEDIATE`);

    it('controle positivo: LISTA + 2 picks da lista do item na versão do informe entram e o commit-check passa; answer_id é gerado e único', async () => {
      const r = await tx(async (c) => {
        const id = await informe(c);
        const a = await respostaOm(c, id, 'LISTA');
        await pick(c, a, await opcao(c, { position: 1 }));
        await pick(c, a, await opcao(c, { position: 2 }));
        await fechaNoCommit(c);
        return (await c.query(`SELECT (SELECT count(*) FROM daily_report_answer_picks WHERE answer_id = $1)::int AS picks, $1::text ~ '^[0-9a-f-]{36}$' AS uuid_ok`, [a])).rows[0];
      });
      expect(r).toEqual({ picks: 2, uuid_ok: true });
    });
    it('NINGUNA sem pick entra; e o commit-check não exige pick dela', async () => {
      await tx(async (c) => {
        const id = await informe(c);
        await respostaOm(c, id, 'NINGUNA');
        await expect(fechaNoCommit(c)).resolves.toBeDefined();
      });
    });
    it('2 informes da mesma guarda (UNIQUE) → 23505 daily_reports_guarda_unica, também com resposta OM + pick no primeiro', async () => {
      const r = await tx(async (c) => {
        const id = await informe(c);
        const a = await respostaOm(c, id, 'LISTA');
        await pick(c, a, await opcao(c));
        return falha(c, `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative_encrypted, narrative_source, device_submitted_at, app_version)
                         VALUES ($1, $2, $3, $4, 'CIFRADO-ESPIA', 'TYPED', now(), '1')`, [uuidv7(), g.workerId, g.slotSegId, g.onDate]);
      });
      expect(r).toMatchObject({ code: '23505', constraint: 'daily_reports_guarda_unica' });
    });
    it('pick com opção de OUTRA versão do PTI → 23514 daily_report_pick_opcao_alheia; com opção de OUTRO item da mesma versão → idem', async () => {
      await tx(async (c) => {
        const id = await informe(c); // informe da versão ptiId
        const a = await respostaOm(c, id, 'LISTA');
        const deOutraVersao = await opcao(c, { pti_version_id: ptiOutro });
        const r = await falha(c, `INSERT INTO daily_report_answer_picks (answer_id, om_option_id) VALUES ($1, $2)`, [a, deOutraVersao]);
        expect(r.code).toBe('23514');
        expect(r.message).toMatch(/daily_report_pick_opcao_alheia/);
        const deOutroItem = await opcao(c, { objective_id: null, activity_id: cat.actSn });
        expect((await falha(c, `INSERT INTO daily_report_answer_picks (answer_id, om_option_id) VALUES ($1, $2)`, [a, deOutroItem])).message).toMatch(/daily_report_pick_opcao_alheia/);
        await pick(c, a, await opcao(c, { position: 2 })); // controle: a opção certa entra
      });
    });
    it('pick com pai NINGUNA → 23514 daily_report_pick_pai_invalido; pick de resposta que não é OM também', async () => {
      await tx(async (c) => {
        const id = await informe(c);
        const a = await respostaOm(c, id, 'NINGUNA');
        const o = await opcao(c);
        const r = await falha(c, `INSERT INTO daily_report_answer_picks (answer_id, om_option_id) VALUES ($1, $2)`, [a, o]);
        expect(r.code).toBe('23514');
        expect(r.message).toMatch(/daily_report_pick_pai_invalido/);
        const sn = (await c.query(`INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code) VALUES ($1, $2, 'SN', 'si') RETURNING answer_id`, [id, cat.objSn])).rows[0].answer_id;
        expect((await falha(c, `INSERT INTO daily_report_answer_picks (answer_id, om_option_id) VALUES ($1, $2)`, [sn, o])).message).toMatch(/daily_report_pick_pai_invalido/);
      });
    });
    it('LISTA sem pick: recusada no commit-check (constraint trigger) — dentro da transação e no COMMIT real (nada fica gravado)', async () => {
      const dentro = await tx(async (c) => {
        const id = await informe(c);
        await respostaOm(c, id, 'LISTA');
        return falha(c, `SET CONSTRAINTS trg_602_lista_exige_pick IMMEDIATE`);
      });
      expect(dentro.code).toBe('23514');
      expect(dentro.message).toMatch(/daily_report_lista_sem_pick/);
      const c = await pool.connect();
      const id = uuidv7();
      try {
        await c.query('BEGIN');
        await informe(c, { id });
        await respostaOm(c, id, 'LISTA');
        await expect(c.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
      } finally {
        await c.query('ROLLBACK').catch(() => undefined);
        c.release();
      }
      expect(Number((await pool.query(`SELECT count(*) AS n FROM daily_reports WHERE id = $1`, [id])).rows[0].n)).toBe(0);
    });
    it('UPDATE e DELETE direto de pick → 55000 (imutável); a mensagem não cita rótulo', async () => {
      await tx(async (c) => {
        const id = await informe(c);
        const a = await respostaOm(c, id, 'LISTA');
        const o1 = await opcao(c);
        await pick(c, a, o1);
        const up = await falha(c, `UPDATE daily_report_answer_picks SET om_option_id = $2 WHERE answer_id = $1`, [a, await opcao(c, { position: 2 })]);
        expect(up.code).toBe('55000');
        expect(up.message).not.toMatch(/ESPIA/);
        expect((await falha(c, `DELETE FROM daily_report_answer_picks WHERE answer_id = $1`, [a])).code).toBe('55000');
      });
    });
    it('os `uq_daily_report_answers_*` seguem de pé: item OM repetido → 23505 uq_daily_report_answers_objective; os 3 índices existem; `answer_id` NOT NULL', async () => {
      const r = await tx(async (c) => {
        const id = await informe(c);
        await respostaOm(c, id, 'NINGUNA');
        return falha(c, `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code) VALUES ($1, $2, 'OM', 'NINGUNA')`, [id, cat.objOm]);
      });
      expect(r).toMatchObject({ code: '23505', constraint: 'uq_daily_report_answers_objective' });
      const idx = await pool.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE tablename = 'daily_report_answers' AND indexname LIKE 'uq_daily_report_answers_%' ORDER BY 1`);
      expect(idx.rows.map((x) => x.indexname)).toEqual(['uq_daily_report_answers_activity', 'uq_daily_report_answers_answer_id', 'uq_daily_report_answers_objective']);
      const col = await pool.query(`SELECT is_nullable FROM information_schema.columns WHERE table_name = 'daily_report_answers' AND column_name = 'answer_id'`);
      expect(col.rows[0].is_nullable).toBe('NO');
    });
    it('purge do paciente leva informe, resposta e picks por CASCADE (cadeia quebrada libera o DELETE); DELETE direto segue recusado', async () => {
      const t4 = `${TAG}-pick-purge`;
      await limparGuarda(pool, t4);
      const g4 = await semearGuarda(pool, t4);
      const pti4 = await inserirPti(pool, { patientId: g4.patientId, serviceId: g4.serviceId, start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objOm], activityIds: [cat.actSn] });
      const rep = uuidv7();
      await pool.query(`INSERT INTO daily_reports (id, worker_id, slot_id, on_date, pti_version_id, narrative_encrypted, narrative_source, device_submitted_at, app_version) VALUES ($1, $2, $3, $4, $5, 'CIFRADO-ESPIA', 'TYPED', now(), '1')`, [rep, g4.workerId, g4.slotSegId, g4.onDate, pti4]);
      const op = (await pool.query(`INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, position, label_encrypted) VALUES ($1, $2, 1, 'CIFRADO-ESPIA') RETURNING id`, [pti4, cat.objOm])).rows[0].id;
      const cx = await pool.connect();
      let ans: string;
      try {
        await cx.query('BEGIN');
        ans = await respostaOm(cx, rep, 'LISTA');
        await pick(cx, ans, op);
        await cx.query('COMMIT');
      } catch (e) {
        await cx.query('ROLLBACK');
        throw e;
      } finally {
        cx.release();
      }
      await expect(pool.query(`DELETE FROM daily_report_answer_picks WHERE answer_id = $1`, [ans])).rejects.toMatchObject({ code: '55000' });
      await pool.query(`DELETE FROM patient_itinerary_assignment WHERE slot_id = $1`, [g4.slotSegId]);
      await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id IN (SELECT id FROM job_postings WHERE patient_id = $1)`, [g4.patientId]);
      await pool.query(`DELETE FROM job_postings WHERE patient_id = $1`, [g4.patientId]);
      await pool.query(`DELETE FROM patients WHERE id = $1`, [g4.patientId]);
      const left = await pool.query(`SELECT (SELECT count(*) FROM daily_reports WHERE id = $1)::int AS r, (SELECT count(*) FROM daily_report_answers WHERE report_id = $1)::int AS a, (SELECT count(*) FROM daily_report_answer_picks WHERE answer_id = $2)::int AS p`, [rep, ans]);
      expect(left.rows[0]).toEqual({ r: 0, a: 0, p: 0 });
      await limparGuarda(pool, t4);
    });
    it('privilégios: app_system INSERT/SELECT sim, UPDATE/DELETE → 42501; enlite_mcp_ro sem NENHUM privilégio (controle positivo: app_runtime consta na ACL)', async () => {
      await tx(async (c) => {
        const id = await informe(c);
        const a = await respostaOm(c, id, 'LISTA');
        const o = await opcao(c);
        await c.query(`SET LOCAL ROLE app_system`);
        await c.query(`SELECT set_config('app.system_context', 'e2e602', true)`);
        await pick(c, a, o);
        expect(Number((await c.query(`SELECT count(*) AS n FROM daily_report_answer_picks WHERE answer_id = $1`, [a])).rows[0].n)).toBe(1);
        expect((await falha(c, `UPDATE daily_report_answer_picks SET om_option_id = om_option_id WHERE answer_id = $1`, [a])).code).toBe('42501');
        expect((await falha(c, `DELETE FROM daily_report_answer_picks WHERE answer_id = $1`, [a])).code).toBe('42501');
      });
      const { rows } = await pool.query<{ acl: string }>(`SELECT relacl::text AS acl FROM pg_class WHERE relname = 'daily_report_answer_picks'`);
      expect(rows[0].acl).toMatch(/app_runtime=ar\//);
      expect(rows[0].acl).not.toMatch(/enlite_mcp_ro/);
    });
  });

  describe('purge e privilégios', () => {
    it('apagar o paciente leva serviço, faixa e informes por CASCADE (lex C4); DELETE direto segue recusado', async () => {
      const t2 = `${TAG}-purge`;
      await limparGuarda(pool, t2);
      const g2 = await semearGuarda(pool, t2);
      const id = uuidv7();
      // com pti_version_id preenchido: na cascata do purge o PTI pode sair ANTES do informe (achado do e2e da API)
      const pti2 = await inserirPti(pool, { patientId: g2.patientId, serviceId: g2.serviceId, start: '2026-01-01', end: '2027-12-31', objectiveIds: [cat.objSn], activityIds: [cat.actSn] });
      await pool.query(
        `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, pti_version_id, narrative_encrypted, narrative_source, device_submitted_at, app_version) VALUES ($1, $2, $3, $4, $5, 'CIFRADO-ESPIA', 'TYPED', now(), '1')`,
        [id, g2.workerId, g2.slotSegId, g2.onDate, pti2],
      );
      await pool.query(`INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code) SELECT $1, id, 'SN', 'si' FROM therapeutic_specific_objectives WHERE daily_scale_code = 'SN' LIMIT 1`, [id]);
      await expect(pool.query(`DELETE FROM daily_reports WHERE id = $1`, [id])).rejects.toMatchObject({ code: '55000' });
      // vaga/candidatura/alocação não têm CASCADE do paciente (fora do escopo da 092): saem antes; o que a 092 prova é o informe
      await pool.query(`DELETE FROM patient_itinerary_assignment WHERE slot_id = $1`, [g2.slotSegId]);
      await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id IN (SELECT id FROM job_postings WHERE patient_id = $1)`, [g2.patientId]);
      await pool.query(`DELETE FROM job_postings WHERE patient_id = $1`, [g2.patientId]);
      await pool.query(`DELETE FROM patients WHERE id = $1`, [g2.patientId]);
      const left = await pool.query(`SELECT (SELECT count(*) FROM daily_reports WHERE id = $1)::int AS r, (SELECT count(*) FROM daily_report_answers WHERE report_id = $1)::int AS a`, [id]);
      expect(left.rows[0]).toEqual({ r: 0, a: 0 });
      await limparGuarda(pool, t2);
    });
    it('app_runtime: INSERT e SELECT sim; UPDATE e DELETE → 42501 (e a view de sinal é legível)', async () => {
      await tx(async (c) => {
        await c.query(`SET LOCAL ROLE app_system`);
        await c.query(`SELECT set_config('app.system_context', 'e2e092', true)`);
        const id = uuidv7();
        await c.query(`INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative_encrypted, narrative_source, device_submitted_at, app_version) VALUES ($1, $2, $3, $4, 'CIFRADO-ESPIA', 'TYPED', now(), '1')`, [id, g.workerId, g.slotSegId, g.onDate]);
        expect(Number((await c.query(`SELECT count(*) AS n FROM daily_reports WHERE id = $1`, [id])).rows[0].n)).toBe(1);
        expect((await falha(c, `UPDATE daily_reports SET app_version = '2' WHERE id = $1`, [id])).code).toBe('42501');
        expect((await falha(c, `DELETE FROM daily_reports WHERE id = $1`, [id])).code).toBe('42501');
        expect((await falha(c, `DELETE FROM daily_report_answers`)).code).toBe('42501');
        await c.query(`SELECT count(*) FROM daily_report_alert_signals`);
      });
    });
    it('RLS: app_runtime SEM identidade/contexto não lê informe (fail-closed: a sessão é recusada, nunca devolve linha)', async () => {
      const id = uuidv7();
      await pool.query(`INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative_encrypted, narrative_source, device_submitted_at, app_version) VALUES ($1, $2, $3, $4, 'CIFRADO-ESPIA', 'TYPED', now(), '1')`, [id, g.workerId, g.slotSegId, g.onDate]);
      try {
        await expect(tx(async (c) => {
          await c.query(`SET LOCAL ROLE app_runtime`);
          await c.query(`SELECT count(*) AS n FROM daily_reports WHERE id = $1`, [id]);
        })).rejects.toThrow(/rls_session_without_identity/);
      } finally {
        await pool.query(`ALTER TABLE daily_reports DISABLE TRIGGER trg_092_daily_report_imutavel`);
        await pool.query(`DELETE FROM daily_reports WHERE id = $1`, [id]);
        await pool.query(`ALTER TABLE daily_reports ENABLE TRIGGER trg_092_daily_report_imutavel`);
      }
    });
  });
});
