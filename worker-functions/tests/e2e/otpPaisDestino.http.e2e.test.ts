/**
 * E3 (D873, revoga o G1): qualquer país de DDI geográfico recebe o código (entrada com `+`); sem `+` e fora de AR/BR é o legado
 * ambíguo (400); DDI inexistente é INVALID_PHONE; o teto diário por país (`OTP_COUNTRY_DAILY_MAX`) recusa com
 * PHONE_COUNTRY_NOT_SUPPORTED e AR/BR não contam. Recusa não grava linha no ledger (`otp_send_events`). Twilio é dublê.
 */
import { fechar, limpar, montarApp, pool, semearFicha, tokenDe, twilioDuble, type AppOtp } from './helpers/otpHttpHarness';

describe('E3: país do destino do OTP (phone-verification/start)', () => {
  let app: AppOtp;
  beforeAll(async () => { app = await montarApp({ OTP_COUNTRY_DAILY_MAX: '1' }); });
  beforeEach(async () => {
    await limpar();
    for (const n of [1, 2, 3, 4, 5, 6]) await semearFicha({ uid: `uid-teste-e3-${n}` });
  });
  afterAll(async () => { await limpar(); await fechar(); });

  const start = (n: number, phone: string) =>
    app.http.post('/api/workers/me/phone-verification/start').set('Authorization', tokenDe(`uid-teste-e3-${n}`)).send({ phone });
  const eventos = async () => (await pool().query('SELECT count(*)::int AS n FROM otp_send_events')).rows[0].n as number;

  it('+1 com "+" envia; 2º do mesmo DDI estoura o teto do país (400 PHONE_COUNTRY_NOT_SUPPORTED, ledger não cresce); AR e BR seguem enviando', async () => {
    const us1 = await start(1, '+12025550123');
    const nUs1 = await eventos();
    const us2 = await start(2, '+12025550124');
    const nUs2 = await eventos();
    const ar = await start(3, '+5491100000000');
    const nAr = await eventos();
    const br = await start(4, '+5511900000000');
    const nBr = await eventos();
    console.info('E3', JSON.stringify({ us1: us1.status, nUs1, us2: us2.status, us2Code: us2.body.code, nUs2, ar: ar.status, nAr, br: br.status, nBr, twilio: twilioDuble.messagesCalls }));
    expect(us1.status).toBe(200);
    expect(nUs1).toBe(1);
    expect(us2.status).toBe(400);
    expect(us2.body.code).toBe('PHONE_COUNTRY_NOT_SUPPORTED');
    expect(nUs2).toBe(1);
    expect(ar.status).toBe(200);
    expect(nAr).toBe(2);
    expect(br.status).toBe(200);
    expect(nBr).toBe(3);
    expect(twilioDuble.messagesCalls).toBe(3);
  });

  it('sem "+" e fora de AR/BR (legado, ambíguo) é 400 PHONE_COUNTRY_NOT_SUPPORTED; DDI inexistente é 400 INVALID_PHONE; nada é enviado', async () => {
    const legado = await start(5, '12025550123');
    const inexistente = await start(6, '+999123456789');
    expect(legado.status).toBe(400);
    expect(legado.body.code).toBe('PHONE_COUNTRY_NOT_SUPPORTED');
    expect(inexistente.status).toBe(400);
    expect(inexistente.body.code).toBe('INVALID_PHONE');
    expect(await eventos()).toBe(0);
    expect(twilioDuble.messagesCalls).toBe(0);
  });
});
