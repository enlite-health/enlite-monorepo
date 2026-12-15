/**
 * PATCH /api/admin/workers/:id/test-flag { isTest: true } grava a dispensa de celular verificado.
 *
 * Por quê: conta is_test nunca recebe OTP (teste não toca canal real), então sem a dispensa ela fica para sempre com
 * `phone_unverified` no dono da completude (migration 594) e nunca vira REGISTERED — derrubava as jornadas do e2e-prod.
 *
 * HTTP real contra a stack de teste, Postgres real, nenhum OTP: o celular NUNCA é verificado aqui.
 *   1. is_test marcado ANTES do cadastro (ordem do e2e-prod) → cadastro completo termina REGISTERED.
 *   2. Controle: mesmo cadastro, sem is_test → INCOMPLETE_REGISTER com `phone_unverified` (a régua do banco segue valendo).
 *   3. is_test marcado DEPOIS do cadastro (único item faltando = phone_unverified) → REGISTERED na hora, sem novo save.
 *   4. Desmarcar NÃO desfaz a dispensa; a trilha de auditoria guarda só o flag.
 *
 * Efeito para fora: virar REGISTERED enfileira `worker.mirror_requested`/`registration_completed` em domain_events
 * (mesmo caminho do `blocked-application-promotion.e2e`); a stack não tem Ana Care nem Pub/Sub reais. Apagados no afterAll.
 */
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import {
  createWorker,
  getWorkerToken,
  savePersonalInfo,
  saveServiceArea,
  saveAvailability,
  saveDocuments,
  cleanupJourneyData,
  DOCS_NON_AT,
  JourneyWorker,
} from './worker-onboarding-journey.helpers';

type Progress = { status: string; missingFields: string[] | null };

describe('test-flag grava a dispensa de celular verificado (conta de teste chega a REGISTERED sem OTP)', () => {
  const api = createApiClient();
  const adminApi = clienteApi();
  let pool: Pool;
  let admin: StaffAuth;
  const ids: string[] = [];

  beforeAll(async () => {
    await waitForBackend(api);
    pool = novoPool();
    admin = await staffAuth('tfdo-admin', 'admin', 'AR');
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [ids]);
    await pool.query(`DELETE FROM worker_admin_audit_log WHERE worker_id = ANY($1::uuid[])`, [ids]);
    await cleanupJourneyData(pool, ids, [], []);
    await pool.end();
  });

  async function novoWorker(tag: string): Promise<{ worker: JourneyWorker; token: string }> {
    const worker = await createWorker(api, `tfdo-${tag}`);
    ids.push(worker.id);
    return { worker, token: await getWorkerToken(api, worker) };
  }

  async function marcarTeste(workerId: string, isTest: boolean): Promise<void> {
    const res = await adminApi.patch(`/api/admin/workers/${workerId}/test-flag`, { isTest }, admin);
    expect([res.status, res.data]).toEqual([200, { success: true, data: { isTest } }]);
  }

  async function completarCadastroSemOtp(w: JourneyWorker, token: string): Promise<void> {
    await savePersonalInfo(api, token, w.id.replace(/\D/g, ''));
    await saveServiceArea(api, token);
    await saveAvailability(api, token);
    await saveDocuments(api, token, w.id, DOCS_NON_AT);
  }

  async function progresso(token: string): Promise<Progress> {
    const res = await api.get('/api/workers/me', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    return { status: res.data.data.status, missingFields: res.data.data.missingFields };
  }

  async function dispensa(workerId: string): Promise<Date | null> {
    const { rows } = await pool.query(`SELECT phone_verification_waived_at FROM workers WHERE id = $1`, [workerId]);
    return rows[0].phone_verification_waived_at;
  }

  it('1. is_test ANTES do cadastro → cadastro completo sem OTP termina REGISTERED', async () => {
    const { worker, token } = await novoWorker('antes');
    expect(await dispensa(worker.id)).toBeNull();

    await marcarTeste(worker.id, true);
    expect(await dispensa(worker.id)).not.toBeNull();

    await completarCadastroSemOtp(worker, token);
    expect(await progresso(token)).toEqual({ status: 'REGISTERED', missingFields: [] });
  });

  it('2. controle: mesmo cadastro sem is_test → INCOMPLETE_REGISTER com phone_unverified', async () => {
    const { worker, token } = await novoWorker('controle');

    await completarCadastroSemOtp(worker, token);

    expect(await progresso(token)).toEqual({ status: 'INCOMPLETE_REGISTER', missingFields: ['phone_unverified'] });
    expect(await dispensa(worker.id)).toBeNull();
  });

  it('3. is_test DEPOIS do cadastro (só faltava phone_unverified) → REGISTERED na hora; 4. desmarcar não desfaz a dispensa', async () => {
    const { worker, token } = await novoWorker('depois');
    await completarCadastroSemOtp(worker, token);
    expect((await progresso(token)).missingFields).toEqual(['phone_unverified']);

    await marcarTeste(worker.id, true);
    expect(await progresso(token)).toEqual({ status: 'REGISTERED', missingFields: [] });
    const gravada = await dispensa(worker.id);
    expect(gravada).not.toBeNull();

    // Marcar de novo não troca o instante; desmarcar não apaga.
    await marcarTeste(worker.id, true);
    await marcarTeste(worker.id, false);
    expect(await dispensa(worker.id)).toEqual(gravada);

    const trilha = await pool.query(
      `SELECT field_name, changes FROM worker_admin_audit_log WHERE worker_id = $1 AND field_name = 'phoneVerificationWaived'`,
      [worker.id],
    );
    expect(trilha.rows).toEqual([{ field_name: 'phoneVerificationWaived', changes: { before: null, after: true } }]);
  });
});
