/**
 * Incident 2026-12-30: a provider typed a phone held by a `caseimport_` record with an `@enlite.import` e-mail.
 * `phone-verification/start` answered PHONE_IN_USE and `account-link/lookup` answered USE_CLAIM, so no code was ever sent.
 * Real HTTP for start/confirm + real Postgres; the only double is the code SENDER (no real channel). Synthetic data.
 */
import { randomUUID } from 'crypto';
import { novaFicha, novoTelefone } from './helpers/phoneVerificationFixtures';
import { startPhoneVerificationHarness, PhoneVerificationHarness } from './helpers/phoneVerificationHarness';
import { AccountLinkService } from '../../src/modules/account-link/AccountLinkService';
import { AccountLinkError } from '../../src/modules/account-link/AccountLinkTypes';

describe('phone holder route: start and account-link agree on who holds the phone', () => {
  let h: PhoneVerificationHarness;
  let link: AccountLinkService;
  beforeAll(async () => {
    h = await startPhoneVerificationHarness();
    link = new AccountLinkService(h.pool);
  });
  afterAll(async () => { await h.close(); });

  const holder = async (authUidPrefix: string, email: string, phone: string | null, mergedInto: string | null = null) =>
    (await h.pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, status, country, timezone, merged_into_id)
       VALUES ($1, $2, $3, 'INCOMPLETE_REGISTER', 'AR', 'America/Argentina/Buenos_Aires', $4) RETURNING id`,
      [`${authUidPrefix}${randomUUID()}`, email, phone, mergedInto],
    )).rows[0].id;
  const importEmail = () => `phr-${randomUUID()}@enlite.import`;
  const realEmail = () => `phr-${randomUUID()}@phr.test`;
  const row = async (id: string) =>
    (await h.pool.query<{ auth_uid: string; merged_into_id: string | null }>(`SELECT auth_uid, merged_into_id FROM workers WHERE id = $1`, [id])).rows[0];
  const lookupCode = async (callerId: string, phone: string): Promise<string> => {
    try {
      await link.lookup((await row(callerId)).auth_uid, phone);
      return 'LINK_OFFERED';
    } catch (err) {
      if (err instanceof AccountLinkError) return err.code;
      throw err;
    }
  };

  it('caseimport_ holder with import e-mail: start sends the claim code to the phone on record, and the code unites the records', async () => {
    const Q = novoTelefone();
    const me = await novaFicha(h.pool, { phone: null });
    const imp = await holder('caseimport_', importEmail(), Q);
    const sentBefore = h.sent.length;

    const s = await h.as(me.id).start({ phone: Q });
    expect(s.status).toBe(200);
    expect(s.json.data).toMatchObject({ status: 'SENT', code: 'CLAIM_PENDING' });
    expect(h.sent.length).toBe(sentBefore + 1);
    expect(h.sent[h.sent.length - 1].toE164).toBe(Q);
    // account-link sends the same holder back to the claim: one exit, not two.
    expect(await lookupCode(me.id, Q)).toBe('USE_CLAIM');

    const c = await h.as(me.id).confirm({ phone: Q, challengeId: s.json.data.challengeId, code: h.lastCode() });
    expect(c.status).toBe(200);
    expect(c.json.data).toMatchObject({ status: 'VERIFIED' });
    expect((await row(imp)).merged_into_id).toBe(me.id);
  });

  it('control: real login holder gets PHONE_IN_USE, no code, and account-link offers the link', async () => {
    const Q = novoTelefone();
    const me = await novaFicha(h.pool, { phone: null });
    await novaFicha(h.pool, { phone: Q, email: realEmail() });
    const sentBefore = h.sent.length;

    const s = await h.as(me.id).start({ phone: Q });
    expect(s.status).toBe(409);
    expect(s.json.code).toBe('PHONE_IN_USE');
    expect(h.sent.length).toBe(sentBefore);
    expect(await lookupCode(me.id, Q)).toBe('LINK_OFFERED');
  });

  it('talentum_ holder (synthetic, never claimable): PHONE_IN_USE and no code', async () => {
    const Q = novoTelefone();
    const me = await novaFicha(h.pool, { phone: null });
    await holder('talentum_', realEmail(), Q);
    const sentBefore = h.sent.length;

    const s = await h.as(me.id).start({ phone: Q });
    expect(s.status).toBe(409);
    expect(s.json.code).toBe('PHONE_IN_USE');
    expect(h.sent.length).toBe(sentBefore);
    expect(await lookupCode(me.id, Q)).toBe('USE_CLAIM');
  });

  it('an import that absorbed a caseimport_ record absorbed no real login: still claimable', async () => {
    const Q = novoTelefone();
    const me = await novaFicha(h.pool, { phone: null });
    const imp = await holder('anacareimport_', importEmail(), Q);
    await holder('caseimport_', importEmail(), null, imp);

    const s = await h.as(me.id).start({ phone: Q });
    expect(s.status).toBe(200);
    expect(s.json.data).toMatchObject({ status: 'SENT', code: 'CLAIM_PENDING' });
  });

  it('control: an import that absorbed a REAL login is not claimable', async () => {
    const Q = novoTelefone();
    const me = await novaFicha(h.pool, { phone: null });
    const imp = await holder('anacareimport_', importEmail(), Q);
    await holder('uid-real-', realEmail(), null, imp);
    const sentBefore = h.sent.length;

    const s = await h.as(me.id).start({ phone: Q });
    expect(s.status).toBe(409);
    expect(s.json.code).toBe('PHONE_IN_USE');
    expect(h.sent.length).toBe(sentBefore);
  });
});
