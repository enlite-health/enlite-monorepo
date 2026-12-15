/**
 * talentum-webhook-health.e2e.test.ts @integration
 *
 * TalentumWebhookHealthService contra Postgres real, in-process (sem HTTP). Prova as três regras da spec 111:
 *  - `veredito_ausente` só conta espelho que tem linha na inbox com a mesma chave (prescreening + profile);
 *  - UNSUPPORTED / REJECTED_SCHEMA contam sem corte de idade e saem quando o estado muda;
 *  - `silencio` só vale das 15 h às 21 h (hora de Buenos Aires) e mede a entrada das DUAS fontes (inbox Talentum + recibo do prescreening-service);
 *  - `card_divergence` conta só divergência espelho × card em que o último movimento da trilha foi automático e que tem
 *    linha na inbox (spec 111, decisão 4).
 *
 * Isolamento: pool de UMA conexão + tabelas TEMP com a mesma estrutura (LIKE … INCLUDING ALL). As TEMP sombreiam as
 * reais no search_path, então o teste não lê nem escreve dado real e não precisa limpar nada.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { TalentumWebhookHealthService } from '../../src/shared/events/TalentumWebhookHealthService';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const H = 3_600_000;

// Instantes UTC explícitos (AR = UTC-3, sem DST).
const AR_0910 = new Date('2026-11-25T12:10:00Z');
const AR_1600 = new Date('2026-11-25T19:00:00Z');

describe('TalentumWebhookHealthService contra Postgres real @integration', () => {
  let pool: Pool;
  let service: TalentumWebhookHealthService;

  const addMirror = (prescreeningId: string, profileId: string, status: string, updatedAt: Date) =>
    pool.query(
      `INSERT INTO talentum_prescreenings (talentum_prescreening_id, talentum_profile_id, job_case_name, status, updated_at)
       VALUES ($1, $2, 'CASO health e2e', $3, $4)`,
      [prescreeningId, profileId, status, updatedAt],
    );
  const addInbox = (state: string, receivedAt: Date, prescreeningId: string | null = null, profileId: string | null = null) =>
    pool.query(
      `INSERT INTO talentum_webhook_inbox
         (received_at, body_hash, action, environment, state, talentum_prescreening_id, talentum_profile_id)
       VALUES ($1, md5(random()::text), 'ANALYZED', 'production', $2, $3, $4)`,
      [receivedAt, state, prescreeningId, profileId],
    );

  /** Recibo do prescreening-service (fixture sintética: uuids inventados; respeita os CHECKs da migration 608). */
  const addReceipt = (receivedAt: Date) =>
    pool.query(
      `INSERT INTO prescreening_event_receipt
         (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, received_at, card_outcome)
       VALUES ($1, $2, $3, $4, 'COMPLETED', 'engine', $5, $5, 'CARD_SAME_STAGE')`,
      [randomUUID(), randomUUID(), randomUUID(), randomUUID(), receivedAt],
    );

  /** Semeia espelho + card + inbox (opcional) + UM movimento da trilha; devolve o id do card. */
  const seedCard = async (o: { mirror: string; card: string; by: string | null; inbox?: boolean; key: string }) => {
    const workerId = randomUUID();
    const jobId = randomUUID();
    await pool.query(
      `INSERT INTO talentum_prescreenings (talentum_prescreening_id, talentum_profile_id, worker_id, job_posting_id, job_case_name, status)
       VALUES ($1, $2, $3, $4, 'CASO health e2e', $5)`,
      ['ps-' + o.key, 'pf-' + o.key, workerId, jobId, o.mirror],
    );
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage)
       VALUES ($1, $2, $3) RETURNING id`,
      [workerId, jobId, o.card],
    );
    await pool.query(
      `INSERT INTO worker_job_application_stage_history (application_id, field_name, new_value, changed_by)
       VALUES ($1, 'application_funnel_stage', $2, $3)`,
      [rows[0].id, o.card, o.by],
    );
    if (o.inbox !== false) await addInbox('PROCESSED', AR_1600, 'ps-' + o.key, 'pf-' + o.key);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
    await pool.query('CREATE TEMP TABLE talentum_webhook_inbox (LIKE talentum_webhook_inbox INCLUDING ALL)');
    await pool.query('CREATE TEMP TABLE prescreening_event_receipt (LIKE prescreening_event_receipt INCLUDING ALL)');
    await pool.query('CREATE TEMP TABLE talentum_prescreenings (LIKE talentum_prescreenings INCLUDING ALL)');
    await pool.query('CREATE TEMP TABLE worker_job_applications (LIKE worker_job_applications INCLUDING ALL)');
    await pool.query('CREATE TEMP TABLE worker_job_application_stage_history (LIKE worker_job_application_stage_history INCLUDING ALL)');
    service = new TalentumWebhookHealthService(pool);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE talentum_webhook_inbox, prescreening_event_receipt, talentum_prescreenings, worker_job_applications, worker_job_application_stage_history');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('espelho COMPLETED antigo sem linha na inbox → veredito_ausente 0 (mesmo com inbox de outra chave)', async () => {
    await addMirror('ps-health-1', 'pf-health-1', 'COMPLETED', new Date(AR_1600.getTime() - 48 * H));
    await addInbox('PROCESSED', AR_1600, 'ps-health-1', 'pf-health-OUTRO'); // a chave é o par, não só um dos ids
    expect((await service.getHealth(AR_1600)).veredito_ausente).toBe(0);
  });

  it('espelho COMPLETED antigo COM linha na inbox da mesma chave → veredito_ausente 1', async () => {
    await addMirror('ps-health-2', 'pf-health-2', 'COMPLETED', new Date(AR_1600.getTime() - 48 * H));
    await addInbox('PROCESSED', new Date(AR_1600.getTime() - 47 * H), 'ps-health-2', 'pf-health-2');
    expect((await service.getHealth(AR_1600)).veredito_ausente).toBe(1);
  });

  it('UNSUPPORTED de 30 h conta; ao mudar o estado (redrive) sai da contagem; PROCESSED não conta', async () => {
    await addInbox('UNSUPPORTED', new Date(AR_1600.getTime() - 30 * H));
    await addInbox('PROCESSED', new Date(AR_1600.getTime() - 30 * H));
    expect((await service.getHealth(AR_1600)).inbox_falha).toBe(1);
    await pool.query(`UPDATE talentum_webhook_inbox SET state = 'PROCESSED' WHERE state = 'UNSUPPORTED'`);
    expect((await service.getHealth(AR_1600)).inbox_falha).toBe(0);
  });

  it('PROCESSED não conta como falha', async () => {
    await addInbox('PROCESSED', AR_1600);
    expect((await service.getHealth(AR_1600)).inbox_falha).toBe(0);
  });

  it('09:10 AR sem eventos → silencio 0', async () => {
    expect((await service.getHealth(AR_0910)).silencio).toBe(0);
  });

  it('16:00 AR sem eventos há 6 h → silencio 1; com evento recente → 0', async () => {
    expect((await service.getHealth(AR_1600)).silencio).toBe(1);
    await addInbox('PROCESSED', new Date(AR_1600.getTime() - H));
    expect((await service.getHealth(AR_1600)).silencio).toBe(0);
  });

  it('16:00 AR com inbox Talentum vazia e recibo do serviço recente → silencio 0; recibo velho (> 6 h) → 1', async () => {
    await addReceipt(new Date(AR_1600.getTime() - 7 * H));
    expect((await service.getHealth(AR_1600)).silencio).toBe(1);
    await addReceipt(new Date(AR_1600.getTime() - H));
    expect((await service.getHealth(AR_1600)).silencio).toBe(0);
  });

  it('card_divergence: espelho QUALIFIED com card REJECTED e último movimento automático conta; autor system:/talentum:/vazio também', async () => {
    await seedCard({ mirror: 'QUALIFIED', card: 'REJECTED', by: null, key: 'div-1' });
    await seedCard({ mirror: 'IN_DOUBT', card: 'COMPLETED', by: 'system:talentum', key: 'div-2' });
    await seedCard({ mirror: 'NOT_QUALIFIED', card: 'QUALIFIED', by: 'talentum:webhook', key: 'div-3' });
    await seedCard({ mirror: 'EXPIRED', card: 'IN_PROGRESS', by: '', key: 'div-4' });
    expect((await service.getHealth(AR_1600)).card_divergence).toBe(4);
  });

  it('card_divergence: humano nosso mexeu por último → não conta', async () => {
    await seedCard({ mirror: 'QUALIFIED', card: 'REJECTED', by: 'firebase-uid-coordenacao', key: 'hum-1' });
    expect((await service.getHealth(AR_1600)).card_divergence).toBe(0);
  });

  it('card_divergence: divergência sem linha na inbox (legado) → não conta', async () => {
    await seedCard({ mirror: 'QUALIFIED', card: 'REJECTED', by: null, inbox: false, key: 'leg-1' });
    expect((await service.getHealth(AR_1600)).card_divergence).toBe(0);
  });

  it('card_divergence: espelho e card coerentes → não conta', async () => {
    await seedCard({ mirror: 'QUALIFIED', card: 'QUALIFIED', by: null, key: 'ok-1' });
    await seedCard({ mirror: 'IN_DOUBT', card: 'QUALIFIED', by: null, key: 'ok-2' });
    await seedCard({ mirror: 'NOT_QUALIFIED', card: 'REJECTED', by: null, key: 'ok-3' });
    await seedCard({ mirror: 'EXPIRED', card: 'SELECTED', by: null, key: 'ok-4' });
    expect((await service.getHealth(AR_1600)).card_divergence).toBe(0);
  });
});
