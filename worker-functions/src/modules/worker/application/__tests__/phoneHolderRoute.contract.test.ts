/**
 * Contract: "who holds this phone" has ONE owner (routePhoneHolder / isSyntheticHolder in isClaimableWorker.ts).
 *
 * Incident 2026-12-30: phone-verification/start answered PHONE_IN_USE ("go link the accounts") and account-link/lookup
 * answered USE_CLAIM ("go verify the phone") for the same holder, so no code was ever sent. The two flows decided
 * "imported" with different rules. This test runs BOTH real flows over the same holders and dies if they point at
 * each other again without the dead-end alarm.
 */
import fs from 'fs';
import path from 'path';
import type { Pool } from 'pg';
import { Result } from '@shared/utils/Result';

const warn = jest.fn();
jest.mock('@shared/logging', () => ({
  logger: { child: () => ({ info: jest.fn(), warn, error: jest.fn() }) },
  reportError: jest.fn(),
  safeErrorFields: () => ({ errorName: 'Error', code: null }),
  loggingAls: { run: jest.fn(), getStore: jest.fn().mockReturnValue(undefined) },
}));
jest.mock('../../../account-link/accountLinkNotice', () => ({ sendLinkedNoticeEmail: jest.fn() }));
jest.mock('../../../account-link/accountLinkEvents', () => ({
  recordAccountLinkEvent: jest.fn().mockResolvedValue(undefined),
  canStartWithinRateLimit: jest.fn().mockResolvedValue(true),
}));

import { StartPhoneVerificationUseCase } from '../../../auth/application/StartPhoneVerificationUseCase';
import { AccountLinkService } from '../../../account-link/AccountLinkService';
import { AccountLinkError } from '../../../account-link/AccountLinkTypes';
import { IMPORT_PREFIXES, routePhoneHolder } from '../isClaimableWorker';
import { SYNTHETIC_AUTH_UID_PREFIXES } from '../../../../infrastructure/services/WorkerPhoneMergeTypes';

type Holder = { id: string; authUid: string; email: string; absorbed?: boolean; route: 'claim' | 'link' | 'team' };
const PHONE = '5491155550001';

async function startOutcome(h: Holder): Promise<string> {
  const workers = {
    findByAuthUid: jest.fn().mockResolvedValue(Result.ok({ id: 'w-own', authUid: 'uid-own', isTest: false })),
    findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok({ ...h, phone: PHONE, isTest: false })),
    hasAbsorbedRealLogin: jest.fn().mockResolvedValue(Result.ok(h.absorbed === true)),
  };
  const verification = { readState: jest.fn().mockResolvedValue({ state: 'no_phone' }) };
  const otp = { start: jest.fn().mockResolvedValue({ challengeId: 'ch-1' }), check: jest.fn(), cancel: jest.fn() };
  const r = await new StartPhoneVerificationUseCase(workers as never, verification as never, otp as never).execute({
    authUid: 'uid-own', email: 'a@b.c', phone: '1155550001',
  });
  return r.isFailure ? String(r.error) : otp.start.mock.calls[0][0].purpose;
}

async function lookupOutcome(h: Holder): Promise<string> {
  const query = jest.fn().mockImplementation((sql: string) => {
    if (sql.includes('WHERE auth_uid')) return Promise.resolve({ rows: [{ id: 'w-own', email: 'a@b.c', auth_uid: 'uid-own', phone: null, updated_at: new Date(), merged_into_id: null }] });
    if (sql.includes('phone = ANY')) return Promise.resolve({ rows: [{ id: h.id, email: h.email, auth_uid: h.authUid, phone: PHONE, updated_at: new Date(), is_test: false }] });
    return Promise.resolve({ rows: [] });
  });
  const service = new AccountLinkService({ query } as unknown as Pool, { otp: {} as never, adminMerge: {} as never, encryption: {} as never, verification: {} as never });
  try {
    await service.lookup('uid-own', '1155550001');
    return 'LINK_OFFERED';
  } catch (err) {
    if (err instanceof AccountLinkError) return err.code;
    throw err;
  }
}

const REAL: Holder = { id: 'h', authUid: 'Xe9eHnchqVbWAbCdEfGhIjKlMnOp', email: 'real@gmail.com', route: 'link' };
const HOLDERS: Array<[string, Holder]> = [
  ['real login', REAL],
  ...IMPORT_PREFIXES.map((p): [string, Holder] => [`import ${p}`, { id: 'h', authUid: `${p}x`, email: 'x@enlite.import', route: 'claim' }]),
  ['caseimport_ (the 2026-12-30 holder)', { id: 'h', authUid: 'caseimport_x', email: 'caseimport_x@enlite.import', route: 'claim' }],
  ['talentum_ (synthetic, never claimable)', { id: 'h', authUid: 'talentum_x', email: 'x@gmail.com', route: 'team' }],
  ['unknown prefix with import e-mail', { id: 'h', authUid: 'futureimport_x', email: 'x@enlite.import', route: 'team' }],
  ['real uid with import e-mail', { id: 'h', authUid: REAL.authUid, email: 'x@enlite.import', route: 'team' }],
  ['import that absorbed a real login', { id: 'h', authUid: 'anacareimport_x', email: 'x@enlite.import', absorbed: true, route: 'team' }],
];

describe('phone holder: start and account-link never point at each other in silence', () => {
  beforeEach(() => warn.mockClear());

  it.each(HOLDERS)('%s', async (_name, holder) => {
    const start = await startOutcome(holder);
    const startWarned = warn.mock.calls.some(([e]) => e?.msg === 'phone_holder_dead_end');
    const lookup = await lookupOutcome(holder);

    expect({ claim: 'claim', link: 'PHONE_IN_USE', team: 'PHONE_IN_USE' }[holder.route]).toBe(start);
    expect({ claim: 'USE_CLAIM', link: 'LINK_OFFERED', team: 'USE_CLAIM' }[holder.route]).toBe(lookup);
    expect(startWarned).toBe(holder.route === 'team');
    const codeSent = start === 'claim';
    const linkOffered = start === 'PHONE_IN_USE' && lookup === 'LINK_OFFERED';
    const deadEndWithAlarm = start === 'PHONE_IN_USE' && lookup === 'USE_CLAIM' && startWarned;
    expect({ start, lookup, startWarned, ok: codeSent || linkOffered || deadEndWithAlarm }).toMatchObject({ ok: true });
    // A code is sent XOR the alarm fires XOR the link is offered: never two exits, never none.
    expect([codeSent, linkOffered, deadEndWithAlarm].filter(Boolean)).toHaveLength(1);
  });

  it('the 2026-12-30 holder gets a claim code (control: a real login does not)', async () => {
    expect(await startOutcome({ id: 'h', authUid: 'caseimport_x', email: 'caseimport_x@enlite.import', route: 'claim' })).toBe('claim');
    expect(await startOutcome(REAL)).toBe('PHONE_IN_USE');
  });

  it('the alarm carries only the uid prefix, never the rest of the uid (it can be a phone)', async () => {
    const repo = { hasAbsorbedRealLogin: jest.fn().mockResolvedValue(Result.ok(false)) };
    const r = await routePhoneHolder(repo, { id: 'h', authUid: 'talentum_5491155550001', email: null });
    expect(r.getValue()).toBe('team');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatchObject({ msg: 'phone_holder_dead_end', uidPrefix: 'talentum_' });
    expect(JSON.stringify(warn.mock.calls[0][0])).not.toContain('5491155550001');
  });

  it('caseimport_ is in the single synthetic list, which the absorbed-login query reads', () => {
    expect(SYNTHETIC_AUTH_UID_PREFIXES).toContain('caseimport_');
    expect(IMPORT_PREFIXES).toContain('caseimport_');
    const repoSrc = fs.readFileSync(path.resolve(__dirname, '../../infrastructure/WorkerRepository.ts'), 'utf8');
    expect(/async hasAbsorbedRealLogin[\s\S]*?\n  }\n/.exec(repoSrc)?.[0]).toContain('[...SYNTHETIC_AUTH_UID_PREFIXES]');
  });

  it('neither flow keeps its own copy of the rule (mechanical gate against a second owner)', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '../../..', rel), 'utf8');
    for (const file of ['auth/application/StartPhoneVerificationUseCase.ts', 'account-link/AccountLinkService.ts']) {
      const src = read(file);
      expect({ file, copies: src.match(/SYNTHETIC_AUTH_UID_PREFIXES|IMPORT_PREFIXES|enlite\.import'/g) ?? [] }).toEqual({ file, copies: [] });
      expect(src).toMatch(/routePhoneHolder|isSyntheticHolder/);
    }
  });
});
