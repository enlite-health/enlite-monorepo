/**
 * Query do T9 (lembrete Talentum) contra POSTGRES REAL — spec 120 T606 / CA-10.
 *   DATABASE_URL=postgresql://enlite_admin:enlite_password@127.0.0.1:5461/enlite_e2e npx jest --config jest.config.repo.js BulkDispatchTalentumIncompleteQuery --maxWorkers=2
 * Só consulta (nada é enviado: sem Twilio/WhatsApp). Fixture inventada, sem PII real.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { TALENTUM_INCOMPLETE_QUERY } from '../../src/modules/notification/application/BulkDispatchTalentumIncompleteUseCase';
import { reminderRecipientGuardsSql } from '../../src/modules/notification/application/reminderRecipientGuards';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@127.0.0.1:5461/enlite_e2e';
const SLUG = 'talentum_incomplete_reminder';

describe('guardas de destinatário do lembrete (SQL gerada)', () => {
  it('snapshot: as guardas do T9 são as de antes da extração', () => {
    expect(reminderRecipientGuardsSql()).toMatchInlineSnapshot(`
"w.status != 'DISABLED'
    AND COALESCE(w.is_test, false) = false
    AND NOT EXISTS (
      SELECT 1 FROM worker_reminder_state wrs
      WHERE wrs.worker_id = w.id
        AND wrs.template_slug IN ('talentum_incomplete_reminder', 'prescreening_incomplete_reminder')
        AND wrs.sent_date = CURRENT_DATE
    )
    -- Excluir números com 3+ undelivered (bloqueado/inativo)
    AND (
      SELECT COUNT(*) FROM whatsapp_bulk_dispatch_logs wbl
      WHERE wbl.worker_id = w.id
        AND wbl.delivery_status = 'undelivered'
        AND wbl.dispatched_at > NOW() - INTERVAL '30 days'
    ) < 3
    -- Excluir opt-out
    AND NOT EXISTS (
      SELECT 1 FROM messaging_opt_out moo
      WHERE moo.worker_id = w.id AND moo.opted_in_at IS NULL
    )"
`);
  });
  it('o T9 usa o módulo (a SQL gerada contém o fragmento inteiro)', () => {
    expect(TALENTUM_INCOMPLETE_QUERY).toContain(reminderRecipientGuardsSql());
  });
});

describe('T9 — elegibilidade (Postgres real)', () => {
  let pool: Pool;
  const workers: string[] = [];
  let job: string;

  async function seed(opts: { talentum?: boolean; receipt?: boolean; isTest?: boolean; status?: string; optOut?: boolean; undelivered?: number; sentToday?: boolean; sentPrescreeningToday?: boolean } = {}): Promise<string> {
    const id = randomUUID();
    workers.push(id);
    const phone = `+54${Math.floor(Math.random() * 1e11).toString().padStart(11, '0')}`;
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, status, is_test) VALUES ($1,$2,$3,$6,$4,$5)`,
      [id, `t606-${id}`, `t606-${id}@exemplo.invalid`, 'REGISTERED', opts.isTest ?? false, phone],
    );
    await pool.query(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, updated_at) VALUES ($1,$2,'IN_PROGRESS', NOW() - INTERVAL '3 days')`,
      [id, job],
    );
    // trigger barra candidatura de worker não-REGISTERED: o status muda depois do card
    if (opts.status) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.status_flow', 'ADMIN_STATUS_CHANGE', true)`); // gatilho exige fluxo declarado
        await c.query(`UPDATE workers SET status = $2 WHERE id = $1`, [id, opts.status]);
        await c.query('COMMIT');
      } finally { c.release(); }
    }
    if (opts.talentum ?? true) {
      await pool.query(
        `INSERT INTO talentum_prescreenings (talentum_prescreening_id, talentum_profile_id, worker_id, job_posting_id, job_case_name, status) VALUES ($1,$1,$2,$3,'caso-t606','INITIATED')`,
        [`t606-${id}`, id, job],
      );
    }
    if (opts.receipt) {
      await pool.query(
        `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, card_outcome) VALUES ($1,$2,$3,$4,'IN_PROGRESS','engine',NOW(),'CARD_SAME_STAGE')`,
        [randomUUID(), randomUUID(), id, job],
      );
    }
    if (opts.optOut) await pool.query(`INSERT INTO messaging_opt_out (worker_id, phone) VALUES ($1,$2)`, [id, phone]);
    for (let i = 0; i < (opts.undelivered ?? 0); i++) {
      await pool.query(
        `INSERT INTO whatsapp_bulk_dispatch_logs (worker_id, triggered_by, template_slug, status, delivery_status, dispatched_at) VALUES ($1,'t606','outro','sent','undelivered',NOW())`,
        [id],
      );
    }
    if (opts.sentToday) await pool.query(`INSERT INTO worker_reminder_state (worker_id, template_slug) VALUES ($1,$2)`, [id, SLUG]);
    if (opts.sentPrescreeningToday) await pool.query(`INSERT INTO worker_reminder_state (worker_id, template_slug) VALUES ($1,'prescreening_incomplete_reminder')`, [id]);
    return id;
  }
  const eligible = async (): Promise<string[]> =>
    (await pool.query<{ worker_id: string }>(TALENTUM_INCOMPLETE_QUERY)).rows.map(r => r.worker_id).filter(id => workers.includes(id));

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    job = (await pool.query<{ id: string }>(`INSERT INTO job_postings (title) VALUES ('vaga-t606') RETURNING id`)).rows[0].id;
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE job_posting_id = $1`, [job]);
    await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM worker_reminder_state WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM talentum_prescreenings WHERE job_posting_id = $1`, [job]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [job]); // cascata remove os cards
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workers]); // cascata remove opt-out
    await pool.end();
  });

  it('CA-10: card Talentum entra; card só com recibo do serviço NÃO entra; card Talentum que já tem recibo NÃO entra', async () => {
    const talentum = await seed();
    const soRecibo = await seed({ talentum: false, receipt: true });
    const talentumComRecibo = await seed({ receipt: true });
    const got = await eligible();
    expect(got).toContain(talentum);
    expect(got).not.toContain(soRecibo);
    expect(got).not.toContain(talentumComRecibo);
  });

  it('guardas intactas: is_test, DISABLED, opt-out, 3 undelivered, já enviado hoje saem; 2 undelivered ainda entra', async () => {
    const ok = await seed({ undelivered: 2 });
    const out = [
      await seed({ isTest: true }), await seed({ status: 'DISABLED' }), await seed({ optOut: true }),
      await seed({ undelivered: 3 }), await seed({ sentToday: true }),
    ];
    const got = await eligible();
    expect(got).toContain(ok);
    out.forEach(id => expect(got).not.toContain(id));
  });

  it('DF-8: quem recebeu hoje o lembrete do pré-screening NÃO entra no T9 (1 por prestador por dia)', async () => {
    const jaRecebeu = await seed({ sentPrescreeningToday: true });
    expect(await eligible()).not.toContain(jaRecebeu);
  });
});
