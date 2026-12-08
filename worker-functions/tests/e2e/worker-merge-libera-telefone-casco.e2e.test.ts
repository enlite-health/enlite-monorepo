/**
 * worker-merge-libera-telefone-casco.e2e.test.ts
 *
 * Postgres REAL (a colisão é do índice idx_workers_phone_unique, que não filtra merged_into_id; mock não a vê).
 * openspec: merge-libera-telefone-dos-cascos.
 *
 * Defeito: sobrevivente com telefone P absorve ficha com T. O casco ficava com T; o `phone/confirm` da sobrevivente com T
 * (UPDATE workers SET phone = T) violava o índice único e a API respondia PHONE_IN_USE (loop que o app não resolve).
 *
 *   1. merge com sobrevivente COM telefone → casco com phone/phone_encrypted NULL; sobrevivente segue com P.
 *   2. a sobrevivente grava T como verificado (markPhoneVerified, o UPDATE do confirm) sem 23505.
 *   3. CONTROLE POSITIVO: casco antigo (pré-fix) ainda com T → o mesmo UPDATE dá 23505 em idx_workers_phone_unique
 *      (prova que o instrumento enxerga a colisão; sem isto o "passou" do item 2 não vale).
 *   4. leitor de dono do telefone (findByPhoneCandidates) ignora casco.
 *   5. undo depois de a sobrevivente ter verificado T (Q2): casco volta com phone NULL, o T da sobrevivente NÃO é limpo.
 *
 * Pré-requisito: Postgres do stack e2e com as migrations aplicadas.
 */

import { Pool } from 'pg';
import { WorkerPhoneMergeService } from '../../src/infrastructure/services/WorkerPhoneMergeService';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { discoverWorkerFkTables } from '../../src/infrastructure/services/WorkerPhoneMergeFkDiscovery';
import { WorkerRepository } from '../../src/modules/worker/infrastructure/WorkerRepository';
import { PgPhoneVerificationRepository } from '../../src/modules/worker/infrastructure/PgPhoneVerificationRepository';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5433/enlite_e2e';

const STAMP = `libtel_e2e_${Date.now()}`;
const TAIL = STAMP.slice(-12);
const id = (n: number) => `0000002${n}-000${n}-000${n}-000${n}-${TAIL}`;

// Pares: A = merge novo; B = casco antigo (controle positivo); C = undo depois de verificar T
const SURV_A = id(1); const ABS_A = id(2);
const SURV_B = id(3); const CASCO_B = id(4);
const SURV_C = id(5); const ABS_C = id(6);
const ALL_IDS = [SURV_A, ABS_A, SURV_B, CASCO_B, SURV_C, ABS_C];

const num = (prefix: string) => `${prefix}${STAMP.slice(-7)}`; // 13 dígitos, únicos por execução
const P_A = num('549780'); const T_A = num('549781');
const P_B = num('549782'); const T_B = num('549783');
const P_C = num('549784'); const T_C = num('549785');

let pool: Pool;
let service: WorkerPhoneMergeService;
let verification: PgPhoneVerificationRepository;

async function insertWorker(workerId: string, tag: string, phone: string | null): Promise<void> {
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, phone, phone_encrypted, status, country, created_at, updated_at)
     VALUES ($1::uuid, $2, $3, $4, $5, 'INCOMPLETE_REGISTER', 'AR', NOW(), NOW())`,
    [workerId, `fb_${tag}_${STAMP}`, `${tag}_${STAMP}@example.com`, phone, phone ? Buffer.from(phone).toString('base64') : null],
  );
}

async function merge(survivorId: string, absorbedId: string, phoneNormalized: string): Promise<number> {
  const outcome = await service.executeSingleMerge({
    survivorId,
    absorbedId,
    phoneNormalized,
    category: 'firebase',
    legalFieldExceptions: [],
    discoveredFks: await discoverWorkerFkTables(pool),
    audit: { source: 'manual' },
    flow: 'PHONE_MERGE',
  });
  return Number((outcome as unknown as { auditId: bigint | number }).auditId);
}

const phoneOf = async (workerId: string) =>
  (await pool.query(`SELECT phone, phone_encrypted, merged_into_id FROM workers WHERE id = $1::uuid`, [workerId])).rows[0];

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool;
  service = new WorkerPhoneMergeService();
  verification = new PgPhoneVerificationRepository(pool);

  await insertWorker(SURV_A, 'sa', P_A);
  await insertWorker(ABS_A, 'aa', T_A);

  await insertWorker(SURV_B, 'sb', P_B);
  await insertWorker(CASCO_B, 'cb', T_B);
  // casco ANTIGO (pré-fix): mergeado e ainda segurando T. Escrita direta de propósito: reproduz o estado dos cascos em prd.
  await pool.query(`UPDATE workers SET merged_into_id = $2::uuid WHERE id = $1::uuid`, [CASCO_B, SURV_B]);

  await insertWorker(SURV_C, 'sc', P_C);
  await insertWorker(ABS_C, 'ac', T_C);
});

afterAll(async () => {
  await pool.query(`DELETE FROM worker_merge_snapshots WHERE absorbed_worker_id = ANY($1::uuid[])`, [ALL_IDS]).catch(() => undefined);
  await pool.query(`DELETE FROM worker_merge_audit WHERE survivor_id = ANY($1::uuid[]) OR absorbed_id = ANY($1::uuid[])`, [ALL_IDS]).catch(() => undefined);
  await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1)`, [ALL_IDS]).catch(() => undefined);
  await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1::uuid[])`, [ALL_IDS]);
  await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ALL_IDS]);
  await pool.end();
});

describe('merge com sobrevivente que JÁ tem telefone libera o casco', () => {
  beforeAll(async () => { await merge(SURV_A, ABS_A, T_A); });

  it('casco fica com phone e phone_encrypted NULL (nunca vazio) e mergeado; sobrevivente segue com P', async () => {
    const casco = await phoneOf(ABS_A);
    expect(casco.phone).toBeNull();
    expect(casco.phone_encrypted).toBeNull();
    expect(casco.merged_into_id).toBe(SURV_A);
    expect((await phoneOf(SURV_A)).phone).toBe(P_A);
  });

  it('a sobrevivente grava T como verificado SEM violar idx_workers_phone_unique (o confirm não dá PHONE_IN_USE)', async () => {
    await expect(
      verification.markPhoneVerified(pool, { workerId: SURV_A, phoneNormalized: T_A, method: 'otp_verify_whatsapp', challengeId: null }),
    ).resolves.toBeUndefined();
    expect((await phoneOf(SURV_A)).phone).toBe(T_A);
  });
});

describe('casco antigo ainda com T (estado de prd antes do data-fix)', () => {
  it('CONTROLE POSITIVO: o mesmo UPDATE do confirm colide em idx_workers_phone_unique', async () => {
    await expect(
      verification.markPhoneVerified(pool, { workerId: SURV_B, phoneNormalized: T_B, method: 'otp_verify_whatsapp', challengeId: null }),
    ).rejects.toMatchObject({ code: '23505', constraint: 'idx_workers_phone_unique' });
  });

  it('findByPhoneCandidates ignora o casco (o dono do telefone é só ficha viva)', async () => {
    const result = await new WorkerRepository().findByPhoneCandidates([T_B]);
    expect(result.isSuccess).toBe(true);
    expect(result.getValue()).toBeNull();
  });
});

describe('undo depois de a sobrevivente ter verificado T (Q2)', () => {
  let auditId: number;
  beforeAll(async () => {
    auditId = await merge(SURV_C, ABS_C, T_C);
    await verification.markPhoneVerified(pool, { workerId: SURV_C, phoneNormalized: T_C, method: 'otp_verify_whatsapp', challengeId: null });
    await service.undoMerge(auditId);
  });

  it('NUNCA limpa o T da sobrevivente', async () => {
    expect((await phoneOf(SURV_C)).phone).toBe(T_C);
  });

  it('o casco é reativado com phone NULL (restaurar T violaria o índice único)', async () => {
    const reativado = await phoneOf(ABS_C);
    expect(reativado.merged_into_id).toBeNull();
    expect(reativado.phone).toBeNull();
    expect(reativado.phone_encrypted).toBeNull();
  });

  it('exatamente 1 dono de T', async () => {
    const owners = await pool.query(`SELECT COUNT(*) AS cnt FROM workers WHERE phone = $1`, [T_C]);
    expect(Number(owners.rows[0].cnt)).toBe(1);
  });
});
