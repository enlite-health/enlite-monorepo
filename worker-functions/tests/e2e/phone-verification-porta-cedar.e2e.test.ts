/**
 * phone-verification-porta-cedar.e2e.test.ts — a PORTA do OTP (`POST /api/workers/me/phone-verification/start|confirm`) pela borda,
 * com o `AuthMiddleware` REAL + `createClientPolicyEngine` (Cedar) REAL + `StaffOrClientEngine`, Postgres real e a cadeia do index.ts
 * (correlation → dbSession → mockAuth). As rotas são as REAIS (`createPhoneVerificationRoutes`), o controller e os casos de uso
 * também. NÃO usa `otpHttpHarness` (troca `requirePermission` por `next()`) nem `phoneVerificationHarness` (não monta o portão):
 * foi por isso que a 403 de "login sem ficha" nunca apareceu em teste (pesquisa-rota-otp-conta-sem-ficha).
 *
 * Único dublê: o ENVIO do código (nenhum SMS/WhatsApp real; `sent` guarda o que a cuidadora leria). Dados sintéticos, sem PII;
 * `iam.*` é append-only → uids com sufixo aleatório por execução.
 *
 * Sabotagem (a prova de que o teste morre): voltar a rota para `requirePermission('worker', 'update')` → o cenário (a) vira 403.
 */
import { randomBytes, randomUUID } from 'crypto';
import { Pool } from 'pg';
import { novoTelefone } from './helpers/phoneVerificationFixtures';
import { montarAppDeFamilia, type AppDeFamilia } from './helpers/permissionFamilyHarness';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = randomBytes(4).toString('hex');
const PEPPER = 'p'.repeat(40);
const PREFIXO = `e2e-otpporta-${RUN}`;
const digits = (p: string) => p.replace(/\D/g, '');
const planoB = () => 'VE' + 'a'.repeat(32); // id de desafio do plano B (sem linha): o reenvio de claim aceita

describe('porta do OTP por Cedar real — login sem ficha chega ao caso de uso; nunca vira 200 sem ficha reclamável', () => {
  let pool: Pool;
  let app: AppDeFamilia;
  let n = 0;
  const sent: Array<{ toE164: string; code: string }> = [];
  const envAnterior: Record<string, string | undefined> = {};

  const token = (uid: string, email: string, role = 'worker') =>
    'Bearer mock_' + Buffer.from(JSON.stringify({ uid, email, role, country: 'AR' })).toString('base64');

  async function chamar(rota: 'start' | 'confirm', tk: string, body: Record<string, unknown>) {
    const res = await fetch(`${app.url}/api/workers/me/phone-verification/${rota}`, {
      method: 'POST',
      headers: { Authorization: tk, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const texto = await res.text();
    return { status: res.status, json: texto ? JSON.parse(texto) : {} };
  }

  /** Ficha IMPORTADA e reclamável: sem login próprio (auth_uid de importação), com o e-mail do futuro token e telefone gravado. */
  async function fichaImportada(): Promise<{ id: string; email: string; phone: string }> {
    const phone = novoTelefone();
    const email = `imp${++n}-${RUN}@anacareimport.invalid`;
    const r = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, status, country, timezone)
       VALUES ($1, $2, $3, 'INCOMPLETE_REGISTER', 'AR', 'America/Argentina/Buenos_Aires') RETURNING id`,
      [`anacareimport_${PREFIXO}-${n}`, email, phone],
    );
    return { id: r.rows[0].id, email, phone };
  }

  /** Ficha PRÓPRIA do login (auth_uid = uid do token), sem telefone gravado. */
  async function fichaPropria(uid: string, email: string): Promise<string> {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO workers (id, auth_uid, email, status, country, timezone, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'INCOMPLETE_REGISTER', 'AR', 'America/Argentina/Buenos_Aires', NOW(), NOW()) RETURNING id`,
      [uid, email],
    );
    return r.rows[0].id;
  }

  const novoUid = () => `${PREFIXO}-${++n}`;

  beforeAll(async () => {
    for (const [k, v] of Object.entries({ USE_MOCK_AUTH: 'true', GCP_PROJECT_ID: 'enlite-e2e', DATABASE_URL })) {
      envAnterior[k] = process.env[k];
      process.env[k] = v;
    }
    pool = new Pool({ connectionString: DATABASE_URL });
    const identity = await import('@modules/identity');
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    const { createClientPolicyEngine } = await import('@modules/identity/clientAuthorization/createClientPolicyEngine');
    const { StaffOrClientEngine } = await import('@modules/identity/clientAuthorization/StaffOrClientEngine');
    const { WorkerRepository } = await import('../../src/modules/worker/infrastructure/WorkerRepository');
    const { PgPhoneVerificationRepository } = await import('../../src/modules/worker/infrastructure/PgPhoneVerificationRepository');
    const { PgOtpChallengeService, DEFAULT_OTP_SEND_LIMITS } = await import('../../src/modules/auth/infrastructure/PgOtpChallengeService');
    const { ConfirmClaimUseCase } = await import('../../src/modules/auth/application/ConfirmClaimUseCase');
    const { ClaimShellAbsorber } = await import('../../src/modules/auth/application/ClaimShellAbsorber');
    const { StartPhoneVerificationUseCase } = await import('../../src/modules/auth/application/StartPhoneVerificationUseCase');
    const { ConfirmPhoneVerificationUseCase } = await import('../../src/modules/auth/application/ConfirmPhoneVerificationUseCase');
    const { PhoneVerificationController } = await import('../../src/modules/auth/interfaces/controllers/PhoneVerificationController');
    const { createPhoneVerificationRoutes } = await import('../../src/modules/auth/interfaces/routes/phoneVerificationRoutes');

    const appPool = DatabaseConnection.getInstance().getPool();
    // Mesma composição de não-staff/staff do index.ts: motor do cliente (Cedar) + legado de staff por trás do StaffOrClientEngine.
    const engine = new StaffOrClientEngine(new identity.SimplifiedAuthorizationEngine(), createClientPolicyEngine(appPool));
    const auth = new identity.AuthMiddleware({ parseCredentials: () => null, authenticate: async () => null } as never, engine as never);

    const sender = { send: async ({ toE164, code }: { toE164: string; code: string }) => { sent.push({ toE164, code }); return { twilioSid: 'SM_FAKE', suppressed: false }; } };
    const semLimite = { ...DEFAULT_OTP_SEND_LIMITS, perPhoneInWindow: 1e6, perWorkerInWindow: 1e6, perPhonePerDay: 1e6, perWorkerPerDay: 1e6 };
    const otp = new PgOtpChallengeService(appPool, sender, () => PEPPER, undefined, semLimite);
    const workers = new WorkerRepository();
    const claim = new ConfirmClaimUseCase(workers, otp, new ClaimShellAbsorber(appPool));
    const controller = new PhoneVerificationController(
      new StartPhoneVerificationUseCase(workers, new PgPhoneVerificationRepository(appPool), otp),
      new ConfirmPhoneVerificationUseCase(workers, new PgPhoneVerificationRepository(appPool), otp, claim, appPool),
    );

    app = await montarAppDeFamilia({
      auth,
      montarRotas: ({ app: x }) => { x.use('/api', createPhoneVerificationRoutes(controller, auth)); },
    });
  }, 30000);

  afterAll(async () => {
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await pool.query(`DELETE FROM otp_challenges WHERE worker_id IN (SELECT id FROM workers WHERE auth_uid LIKE $1 OR auth_uid LIKE $2 OR email LIKE $3)`,
      [`${PREFIXO}-%`, `anacareimport_${PREFIXO}-%`, `%-${RUN}@%`]);
    await pool.query(`DELETE FROM users WHERE firebase_uid LIKE $1`, [`${PREFIXO}-%`]);
    await pool.query(`DELETE FROM workers WHERE auth_uid LIKE $1 OR auth_uid LIKE $2 OR email LIKE $3`, [`${PREFIXO}-%`, `anacareimport_${PREFIXO}-%`, `%-${RUN}@%`]);
    await pool.end();
    for (const [k, v] of Object.entries(envAnterior)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  });

  it('(a) login SEM ficha + ficha importada reclamável do mesmo e-mail → start NÃO é 403: chega ao caso de uso (200 CLAIM_PENDING) e o confirm une', async () => {
    const imp = await fichaImportada();
    const tk = token(novoUid(), imp.email);
    const antes = sent.length;

    const s = await chamar('start', tk, { challengeId: planoB() });
    expect(s.status).not.toBe(403);
    expect([s.status, s.json.code ?? s.json.data?.code]).toEqual([200, 'CLAIM_PENDING']);
    expect(sent.length).toBe(antes + 1);
    expect(sent[sent.length - 1].toE164).toBe(`+${digits(imp.phone)}`); // o código vai ao número GRAVADO na ficha, não a quem chamou

    const c = await chamar('confirm', tk, { challengeId: s.json.data.challengeId, code: sent[sent.length - 1].code });
    expect(c.status).not.toBe(403);
    expect([c.status, c.json.data?.status]).toEqual([200, 'VERIFIED']);
  });

  it('(b) login COM ficha → phone_verify segue funcionando (start 200 SENT, confirm 200 VERIFIED)', async () => {
    const uid = novoUid();
    const email = `${uid}@e2e.local`;
    await fichaPropria(uid, email);
    const tk = token(uid, email);
    const phone = novoTelefone();
    const antes = sent.length;

    const s = await chamar('start', tk, { phone });
    expect([s.status, s.json.data?.status]).toEqual([200, 'SENT']);
    expect(sent.length).toBe(antes + 1);

    const c = await chamar('confirm', tk, { phone, challengeId: s.json.data.challengeId, code: sent[sent.length - 1].code });
    expect([c.status, c.json.data?.status]).toEqual([200, 'VERIFIED']);
  });

  it('(c) login SEM ficha e SEM ficha reclamável → nunca 200 e nunca envia código (WORKER_NOT_FOUND / CANDIDATE_NOT_FOUND)', async () => {
    const uid = novoUid();
    const tk = token(uid, `${uid}@e2e.local`);
    const antes = sent.length;

    const comTelefone = await chamar('start', tk, { phone: novoTelefone() });
    expect([comTelefone.status, comTelefone.json.code]).toEqual([404, 'WORKER_NOT_FOUND']);

    const reenvio = await chamar('start', tk, { challengeId: planoB() });
    expect([reenvio.status, reenvio.json.code]).toEqual([400, 'CANDIDATE_NOT_FOUND']);

    const confirma = await chamar('confirm', tk, { phone: novoTelefone(), challengeId: randomUUID(), code: '000000' });
    expect([confirma.status, confirma.json.code]).toEqual([404, 'WORKER_NOT_FOUND']); // o portão deixa passar (≠ 403); quem recusa é o caso de uso
    expect(sent.length).toBe(antes);
  });

  it('(d) token de OUTRA conta não reclama a ficha: e-mail diferente → CANDIDATE_NOT_FOUND; ficha que já tem login → NOT_IMPORTABLE; nada é enviado', async () => {
    const alvo = await fichaImportada();
    const antes = sent.length;

    const outroEmail = await chamar('start', token(novoUid(), `outra-${RUN}@e2e.local`), { challengeId: planoB() });
    expect([outroEmail.status, outroEmail.json.code]).toEqual([400, 'CANDIDATE_NOT_FOUND']);

    // A ficha ganha login de outra conta (já não é reclamável): quem tem o e-mail mas não é o dono do login é recusado.
    await pool.query(`UPDATE workers SET auth_uid = $2 WHERE id = $1`, [alvo.id, `${PREFIXO}-dono-${n}`]);
    const jaTemLogin = await chamar('start', token(novoUid(), alvo.email), { challengeId: planoB() });
    expect(jaTemLogin.status).toBe(400);
    expect(['NOT_IMPORTABLE', 'CANDIDATE_NOT_FOUND']).toContain(jaTemLogin.json.code);
    expect(sent.length).toBe(antes);
  });

  it('STAFF que também é prestador (com ficha) não perde a porta: start → 200 SENT; staff SEM ficha chega ao caso de uso (404), não ao 403 do portão', async () => {
    const uid = novoUid();
    const email = `${uid}@e2e.local`;
    await fichaPropria(uid, email);
    await pool.query(
      `INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id) VALUES ($1, $2, 'admin', 'ACTIVE', true, '00000000-0000-0000-0000-000000000001')`,
      [uid, email],
    );
    const comFicha = await chamar('start', token(uid, email, 'admin'), { phone: novoTelefone() });
    expect([comFicha.status, comFicha.json.data?.status]).toEqual([200, 'SENT']);

    const semFichaUid = novoUid();
    await pool.query(
      `INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id) VALUES ($1, $2, 'admin', 'ACTIVE', true, '00000000-0000-0000-0000-000000000001')`,
      [semFichaUid, `${semFichaUid}@e2e.local`],
    );
    const semFicha = await chamar('start', token(semFichaUid, `${semFichaUid}@e2e.local`, 'admin'), { phone: novoTelefone() });
    expect([semFicha.status, semFicha.json.code]).toEqual([404, 'WORKER_NOT_FOUND']);
  });
});
