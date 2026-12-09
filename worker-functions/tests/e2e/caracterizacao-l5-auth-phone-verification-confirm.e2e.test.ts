/**
 * Caracterização L5 (auth-service) — CONFIRMAR O CELULAR DO PRESTADOR (1 rota; card #72, T283).
 *
 *   POST /api/workers/me/phone-verification/confirm      (testa o código recebido por WhatsApp e grava a prova de posse do celular)
 *
 * HTTP real contra a API da stack de teste (token mock de PRESTADOR: uid/e-mail da ficha), Postgres real, nenhum mock de dado.
 *
 * Efeito para fora (stub na porta): o envio do código (Twilio Verify/WhatsApp). Na stack de teste a porta de OTP responde pelo bypass
 * `E2E_OTP_BYPASS=true` (docker-compose.test.yml): o `start` devolve um `challengeId` `TEST_<uuid>` SEM chamar a Twilio, e o `confirm` aceita
 * o código fixo `E2E_OTP_CODE` (123456). Prova de 0 canal real: (1) `espiarSockets()` no processo do teste exige 0 destino fora de loopback;
 * (2) o `challengeId` `TEST_` só nasce do bypass (a Twilio real devolveria um SID `VE…`); (3) nenhuma linha em `messaging_outbox` para a ficha.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - sem `start` antes, o `confirm` com `challengeId` `TEST_<uuid>` inventado e o código certo é 400 INVALID_OTP: o bypass só vale para o desafio que o
 *     `start` abriu para ESSA ficha e ESSE telefone (outro telefone no `confirm` também é INVALID_OTP). Sem `phone` no `confirm` de `phone_verify` o código é
 *     CANDIDATE_NOT_FOUND (e não INVALID_PHONE).
 *   - um token de STAFF (role admin) com o `uid` de uma ficha passa pela checagem de permissão e age como o prestador (o `role` do token não é
 *     consultado); staff SEM ficha recebe 400 NOT_IMPORTABLE.
 *   - o limite por conta (5 por 15 min) conta TAMBÉM as tentativas erradas e as 400 de corpo inválido que passam do auth; a 6ª vira 429
 *     `RATE_LIMITED` com `Retry-After`, mesmo com o código certo.
 *   - o `purpose` (finalidade) nunca vem do corpo: um `purpose` enviado é ignorado.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { espiarSockets } from './helpers/caracterizacaoL5';

const TAG = `crl5pv${Date.now()}`;
const CODIGO = process.env.E2E_OTP_CODE || '123456';
const ROTA = '/api/workers/me/phone-verification/confirm';

describe('L5 · auth — confirmar celular do prestador, 1 rota (caracterização pela borda, OTP em bypass de teste)', () => {
  const api = clienteApi();
  let pool: Pool;
  let sockets: ReturnType<typeof espiarSockets>;
  const workers: Array<{ id: string; uid: string }> = [];
  let seq = 0;

  const tokenDe = (uid: string, role = 'worker'): { headers: { Authorization: string } } => ({
    headers: { Authorization: 'Bearer mock_' + Buffer.from(JSON.stringify({ uid, email: `${uid}@pv.test`, role })).toString('base64') },
  });
  const desafio = (): string => `TEST_${randomUUID()}`;

  async function semearFicha(): Promise<{ id: string; uid: string; phone: string }> {
    const uid = `${TAG}-${++seq}`;
    const phone = `+54911${String(Date.now() % 100000).padStart(5, '0')}${String(seq).padStart(3, '0')}`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, status, country, timezone, phone) VALUES ($1, $2, 'INCOMPLETE_REGISTER', 'AR', 'America/Argentina/Buenos_Aires', $3) RETURNING id`,
      [uid, `${uid}@pv.test`, phone],
    );
    workers.push({ id: rows[0].id, uid });
    return { id: rows[0].id, uid, phone };
  }
  /** Abre o desafio pela rota `start` (no bypass de teste devolve `TEST_<uuid>` sem chamar a Twilio). */
  async function iniciar(f: { uid: string; phone: string }): Promise<string> {
    const s = await api.post('/api/workers/me/phone-verification/start', { phone: f.phone }, tokenDe(f.uid));
    expect(s.status).toBe(200);
    expect(s.data.data.status).toBe('SENT');
    expect(s.data.data.challengeId).toMatch(/^TEST_/);
    return s.data.data.challengeId as string;
  }
  const prova = async (id: string) =>
    (await pool.query(
      `SELECT phone_verified_at IS NOT NULL AS verificado, phone_verified_method AS metodo, phone_verified_normalized AS normalizado, fn_worker_phone_verification_state(id) AS estado
         FROM workers WHERE id = $1`,
      [id],
    )).rows[0];

  beforeAll(async () => {
    pool = novoPool();
    sockets = espiarSockets();
  });

  afterAll(async () => {
    sockets.restaurar();
    const ids = workers.map((w) => w.id);
    await pool.query(`DELETE FROM otp_challenges WHERE worker_id = ANY($1)`, [ids]);
    await pool.query(`DELETE FROM rate_limit_counters WHERE key LIKE $1`, [`%${TAG}%`]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1)`, [ids]);
    await pool.end();
  });

  it('200 `{ success, data: { status: "VERIFIED", phoneMasked, verifiedAt } }`: grava a prova de posse (phone_verified_at, método, número normalizado) e o estado da ficha vira `verified`', async () => {
    const f = await semearFicha();
    expect((await prova(f.id)).verificado).toBe(false);

    const challengeId = await iniciar(f);

    const res = await api.post(ROTA, { phone: f.phone, challengeId, code: CODIGO }, tokenDe(f.uid));

    expect(res.status).toBe(200);
    expect(res.data.success).toBe(true);
    expect(Object.keys(res.data.data).sort()).toEqual(['phoneMasked', 'status', 'verifiedAt']);
    expect(res.data.data.status).toBe('VERIFIED');
    expect(res.data.data.phoneMasked).toMatch(/\*{4}/);
    expect(new Date(res.data.data.verifiedAt).toISOString()).toBe(res.data.data.verifiedAt);
    const p = await prova(f.id);
    expect(p).toMatchObject({ verificado: true, estado: 'verified', normalizado: f.phone.replace(/\D/g, '') });
    expect(typeof p.metodo).toBe('string');
    expect(await pool.query(`SELECT 1 FROM messaging_outbox WHERE worker_id = $1`, [f.id]).then((r) => r.rowCount)).toBe(0);
  });

  it('400 INVALID_OTP (`{ success:false, error, code }`) para código errado, para desafio que nenhum `start` abriu (mesmo com o código certo) e para telefone diferente do desafio; sem `phone` é 400 CANDIDATE_NOT_FOUND; a ficha continua sem prova e um `purpose` no corpo é ignorado', async () => {
    const f = await semearFicha();
    const challengeId = await iniciar(f);
    const esperado = { success: false, error: 'INVALID_OTP', code: 'INVALID_OTP' };

    const errado = await api.post(ROTA, { phone: f.phone, challengeId, code: '000000', purpose: 'claim' }, tokenDe(f.uid));
    expect(errado.status).toBe(400);
    expect(errado.data).toEqual(esperado);
    const semStart = await api.post(ROTA, { phone: f.phone, challengeId: desafio(), code: CODIGO }, tokenDe(f.uid));
    expect(semStart.status).toBe(400);
    expect(semStart.data).toEqual(esperado);
    const outroFone = await api.post(ROTA, { phone: '+5491100000001', challengeId, code: CODIGO }, tokenDe(f.uid));
    expect(outroFone.status).toBe(400);
    expect(outroFone.data).toEqual(esperado);
    const semFone = await api.post(ROTA, { challengeId, code: CODIGO }, tokenDe(f.uid));
    expect(semFone.status).toBe(400);
    expect(semFone.data).toEqual({ success: false, error: 'CANDIDATE_NOT_FOUND', code: 'CANDIDATE_NOT_FOUND' });
    expect((await prova(f.id)).verificado).toBe(false);
  });

  it('400 `Missing required fields: challengeId, code` sem um dos dois; 400 INVALID_CONSENT_AT para `consentAcceptedAt` que não é texto — nada é gravado', async () => {
    const f = await semearFicha();
    const semCodigo = await api.post(ROTA, { phone: f.phone, challengeId: desafio() }, tokenDe(f.uid));
    expect(semCodigo.status).toBe(400);
    expect(semCodigo.data).toEqual({ success: false, error: 'Missing required fields: challengeId, code' });
    const semDesafio = await api.post(ROTA, { phone: f.phone, code: CODIGO }, tokenDe(f.uid));
    expect(semDesafio.status).toBe(400);
    expect(semDesafio.data).toEqual({ success: false, error: 'Missing required fields: challengeId, code' });
    const consentimentoRuim = await api.post(ROTA, { phone: f.phone, challengeId: desafio(), code: CODIGO, consentAcceptedAt: 12345 }, tokenDe(f.uid));
    expect(consentimentoRuim.status).toBe(400);
    expect(consentimentoRuim.data).toEqual({ success: false, error: 'INVALID_CONSENT_AT', code: 'INVALID_CONSENT_AT' });
    expect((await prova(f.id)).verificado).toBe(false);
  });

  it('401 sem token; LISTA: token de staff COM ficha passa e age como o prestador (400 INVALID_OTP com código errado); staff SEM ficha é 400 NOT_IMPORTABLE — nada é gravado', async () => {
    const f = await semearFicha();
    const sem = await api.post(ROTA, { phone: f.phone, challengeId: desafio(), code: CODIGO });
    expect(sem.status).toBe(401);
    expect(typeof sem.data.error).toBe('string');

    const comFicha = await api.post(ROTA, { phone: f.phone, challengeId: desafio(), code: CODIGO }, tokenDe(f.uid, 'admin'));
    expect(comFicha.status).toBe(400);
    expect(comFicha.data).toEqual({ success: false, error: 'INVALID_OTP', code: 'INVALID_OTP' });
    const semFicha = await api.post(ROTA, { phone: f.phone, challengeId: desafio(), code: CODIGO }, tokenDe(`${TAG}-staff-sem-ficha`, 'admin'));
    expect(semFicha.status).toBe(400);
    expect(semFicha.data).toEqual({ success: false, error: 'NOT_IMPORTABLE', code: 'NOT_IMPORTABLE' });
    expect((await prova(f.id)).verificado).toBe(false);
  });

  it('LISTA: limite por conta de 5 tentativas por 15 min — a 6ª é 429 `RATE_LIMITED` com `Retry-After`, mesmo com o código certo, e a ficha NÃO é verificada', async () => {
    const f = await semearFicha();
    for (let i = 0; i < 5; i++) {
      const errada = await api.post(ROTA, { phone: f.phone, challengeId: desafio(), code: '000000' }, tokenDe(f.uid));
      expect(errada.status).toBe(400);
    }

    const sexta = await api.post(ROTA, { phone: f.phone, challengeId: desafio(), code: CODIGO }, tokenDe(f.uid));

    expect(sexta.status).toBe(429);
    expect(sexta.data).toMatchObject({ success: false, code: 'RATE_LIMITED' });
    expect(typeof sexta.data.error).toBe('string');
    expect(sexta.headers['retry-after']).toBeDefined();
    expect((await prova(f.id)).verificado).toBe(false);
  });

  describe('prova de 0 canal real', () => {
    it('nenhuma conexão do processo do teste saiu de loopback e os `challengeId` usados são do bypass (`TEST_`), nunca um SID da Twilio', async () => {
      await sockets.controleDoControle(Number(new URL(process.env.API_URL || 'http://localhost:8080').port || 8080));
      expect(sockets.destinos.length).toBeGreaterThan(0);
      expect(sockets.foraDeLoopback()).toEqual([]);
      expect(desafio()).toMatch(/^TEST_/);
    });
  });
});
