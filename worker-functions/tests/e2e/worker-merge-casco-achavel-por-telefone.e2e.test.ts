/**
 * worker-merge-casco-achavel-por-telefone.e2e.test.ts
 *
 * Postgres REAL. Continuação de worker-merge-libera-telefone-casco (PR #945): o merge deixa phone/phone_encrypted do
 * casco NULL quando a sobrevivente já tem telefone. O webhook do Talentum achava o casco pelo telefone antigo
 * (findByPhoneCandidates com includeMerged) para canonicalizar na sobrevivente; com o casco sem telefone, payload
 * com o telefone antigo + e-mail diferente + sem CUIL não achava ninguém e o auto-create criava worker DUPLICADO.
 *
 * O telefone liberado fica no snapshot do merge (worker_merge_snapshots.payload.worker_row.phone), sem migration.
 *
 *   1. includeMerged por T acha o casco liberado; a canonicalização dá a sobrevivente.
 *   2. sem includeMerged continua ignorando o casco.
 *   3. resolveOrCreateWorker do Talentum ({T, e-mail diferente, sem CUIL}) resolve na sobrevivente e NÃO cria worker.
 *   4. merge desfeito: T volta ao reativado, que resolve nele mesmo (não na antiga sobrevivente).
 *   5. data-fix dos cascos antigos: o casco limpo continua achável; casco legado SEM snapshot fica de fora (não é limpo).
 *
 * Pré-requisito: Postgres com as migrations aplicadas (não precisa da API).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Pool } from 'pg';
import { WorkerPhoneMergeService } from '../../src/infrastructure/services/WorkerPhoneMergeService';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { discoverWorkerFkTables } from '../../src/infrastructure/services/WorkerPhoneMergeFkDiscovery';
import { WorkerRepository } from '../../src/modules/worker/infrastructure/WorkerRepository';
import { resolveCanonicalWorkerId } from '../../src/shared/database/resolveCanonicalWorkerId';
import { ProcessTalentumPrescreening } from '../../src/modules/matching/application/ProcessTalentumPrescreening';
import { countExposed, liberar } from '../../scripts/data-fix-liberar-telefone-cascos';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5433/enlite_e2e';

const STAMP = `cascoach_e2e_${Date.now()}`;
const TAIL = STAMP.slice(-12);
const id = (n: number) => `0000003${n}-000${n}-000${n}-000${n}-${TAIL}`;

// A = merge novo (cenário principal); B = merge desfeito; C = casco legado SEM snapshot; D = casco antigo COM snapshot
const SURV_A = id(1); const ABS_A = id(2);
const SURV_B = id(3); const ABS_B = id(4);
const SURV_C = id(5); const CASCO_C = id(6);
const SURV_D = id(7); const CASCO_D = id(8);
const ALL_IDS = [SURV_A, ABS_A, SURV_B, ABS_B, SURV_C, CASCO_C, SURV_D, CASCO_D];

const num = (prefix: string) => `${prefix}${STAMP.slice(-7)}`;
const P_A = num('549790'); const T_A = num('549791');
const P_B = num('549792'); const T_B = num('549793');
const P_C = num('549794'); const T_C = num('549795');
const P_D = num('549796'); const T_D = num('549797');
const EMAIL_OUTRO = `outro_${STAMP}@example.com`;

let pool: Pool;
let service: WorkerPhoneMergeService;
let repo: WorkerRepository;
let backupDir: string;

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
  (await pool.query(`SELECT phone, merged_into_id FROM workers WHERE id = $1::uuid`, [workerId])).rows[0];

const idsMerged = async (phone: string): Promise<string[]> =>
  (await repo.findByPhoneCandidates([phone], { includeMerged: true })).ids ?? [];

function talentum(): ProcessTalentumPrescreening {
  // resolveOrCreateWorker só toca workerLookup + pool; os demais colaboradores não participam da resolução do worker.
  return new ProcessTalentumPrescreening(
    {} as never, repo as never, {} as never, pool, {} as never, { notify: async () => undefined },
  );
}

const payloadDe = (phoneNumber: string, email: string, profileId: string) =>
  ({ data: { profile: { id: profileId, email, phoneNumber, cuil: undefined } } }) as never;

const countByEmail = async (email: string) =>
  Number((await pool.query(`SELECT COUNT(*) AS n FROM workers WHERE LOWER(email) = LOWER($1)`, [email])).rows[0].n);

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool;
  service = new WorkerPhoneMergeService();
  repo = new WorkerRepository();
  backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'casco-achavel-'));

  await insertWorker(SURV_A, 'sa', P_A); await insertWorker(ABS_A, 'aa', T_A);
  await insertWorker(SURV_B, 'sb', P_B); await insertWorker(ABS_B, 'ab', T_B);
  await insertWorker(SURV_C, 'sc', P_C); await insertWorker(CASCO_C, 'cc', T_C);
  await insertWorker(SURV_D, 'sd', P_D); await insertWorker(CASCO_D, 'cd', T_D);

  await merge(SURV_A, ABS_A, T_A);
  const auditB = await merge(SURV_B, ABS_B, T_B);
  await service.undoMerge(auditB);

  // C: casco legado (merge sem auditoria/snapshot) ainda segurando T. Escrita direta de propósito: estado de prd.
  await pool.query(`UPDATE workers SET merged_into_id = $2::uuid WHERE id = $1::uuid`, [CASCO_C, SURV_C]);

  // D: casco antigo (pré-#945): merge COM snapshot, depois o casco volta a segurar T (o que o merge antigo deixava).
  await merge(SURV_D, CASCO_D, T_D);
  await pool.query(`UPDATE workers SET phone = $2, phone_encrypted = $3 WHERE id = $1::uuid`, [CASCO_D, T_D, Buffer.from(T_D).toString('base64')]);
});

afterAll(async () => {
  await pool.query(`DELETE FROM worker_merge_snapshots WHERE absorbed_worker_id = ANY($1::uuid[])`, [ALL_IDS]).catch(() => undefined);
  await pool.query(`DELETE FROM worker_merge_audit WHERE survivor_id = ANY($1::uuid[]) OR absorbed_id = ANY($1::uuid[])`, [ALL_IDS]).catch(() => undefined);
  await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1)`, [ALL_IDS]).catch(() => undefined);
  await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1::uuid[])`, [ALL_IDS]);
  await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ALL_IDS]);
  await pool.end();
  fs.rmSync(backupDir, { recursive: true, force: true });
});

describe('merge com sobrevivente que já tem telefone: o casco liberado continua achável por T', () => {
  it('pré-condição: o casco ficou sem telefone e a sobrevivente segue com P', async () => {
    expect((await phoneOf(ABS_A)).phone).toBeNull();
    expect((await phoneOf(SURV_A)).phone).toBe(P_A);
  });

  it('findByPhoneCandidates com includeMerged devolve o casco, e a canonicalização dá a sobrevivente', async () => {
    const ids = await idsMerged(T_A);
    expect(ids).toEqual([ABS_A]);
    expect(await resolveCanonicalWorkerId(pool, ids[0])).toBe(SURV_A);
  });

  it('sem includeMerged continua ignorando o casco (leitores de dono do telefone não mudam)', async () => {
    const result = await repo.findByPhoneCandidates([T_A]);
    expect(result.getValue()).toBeNull();
  });

  it('Talentum {telefone T, e-mail diferente, sem CUIL} resolve na SOBREVIVENTE e NÃO cria worker', async () => {
    const before = await countByEmail(EMAIL_OUTRO);
    const r = await (talentum() as unknown as {
      resolveOrCreateWorker(p: never, dryRun: boolean): Promise<{ workerId: string | null }>;
    }).resolveOrCreateWorker(payloadDe(T_A, EMAIL_OUTRO, `p_${TAIL}`), false);
    expect(r.workerId).toBe(SURV_A);
    expect(await countByEmail(EMAIL_OUTRO)).toBe(before);
  });
});

describe('merge desfeito: o worker reativado volta a ser o dono de T (sem apontar para a antiga sobrevivente)', () => {
  it('includeMerged por T devolve o reativado, que é a própria raiz (não a sobrevivente)', async () => {
    const reativado = await phoneOf(ABS_B);
    expect(reativado.merged_into_id).toBeNull();
    expect(reativado.phone).toBe(T_B);
    const ids = await idsMerged(T_B);
    expect(ids).toEqual([ABS_B]);
    expect(await resolveCanonicalWorkerId(pool, ids[0])).toBe(ABS_B);
  });
});

describe('data-fix dos cascos antigos', () => {
  it('pré-condição: C (legado, sem snapshot) e D (antigo, com snapshot) seguram T e a leitura includeMerged por phone os acha', async () => {
    expect(await idsMerged(T_C)).toEqual([CASCO_C]);
    expect(await idsMerged(T_D)).toEqual([CASCO_D]);
  });

  it('apply limpa D (com snapshot) e o deixa ACHÁVEL por T; C (sem snapshot) fica de fora, intacto', async () => {
    const expected = await countExposed(pool);
    expect(expected).toBeGreaterThanOrEqual(1);
    const dry = await liberar(pool, { apply: false, expected: null, backupFile: null, restoreFile: null });
    expect(dry.exposedBefore).toBe(expected);
    expect(dry.semRastro).toBeGreaterThanOrEqual(1); // C

    const r = await liberar(pool, { apply: true, expected, backupFile: path.join(backupDir, 'cascos.jsonl'), restoreFile: null });
    expect(r.updated).toBe(expected);

    expect((await phoneOf(CASCO_D)).phone).toBeNull();
    expect(await idsMerged(T_D)).toEqual([CASCO_D]);
    expect(await resolveCanonicalWorkerId(pool, CASCO_D)).toBe(SURV_D);
    expect((await phoneOf(CASCO_C)).phone).toBe(T_C);
  });
});
