/**
 * VacancyInviteGuard.test.ts — spec 106. O invólucro (`assertVacancyInviteAllowed` / `resolveInviteVerdicts`) sobre a
 * linha que a `inviteVerdictSql` devolve. A REGRA em SQL é provada contra Postgres real em
 * tests/e2e/invite-verdict-contract.integration.test.ts; aqui o SQL é dublê e o KMS também (nunca o real).
 */
import { Pool } from 'pg';
import {
  assertVacancyInviteAllowed,
  inviteVerdictSql,
  InviteVerdictRow,
  resendCooldownUntilSql,
  resolveInviteVerdicts,
  VACANCY_INVITE_CODES,
} from '../VacancyInviteGuard';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

function row(over: Partial<InviteVerdictRow> = {}): InviteVerdictRow {
  return {
    worker_id: 'w-1', worker_status: 'REGISTERED', code_pre: null, country_ar: true, phone_ar_plain: true,
    has_wa: false, whatsapp_phone_encrypted: null, phone: '+5491100000001', code_post: null, until: null,
    template_slug: 'ar_vacancy_match_complete', ...over,
  };
}
const waRow = (id: string, plain: string, over: Partial<InviteVerdictRow> = {}) =>
  row({ worker_id: id, has_wa: true, whatsapp_phone_encrypted: b64(plain), ...over });

function countingEnc(opts: { throwFor?: string[] } = {}) {
  const calls: string[] = [];
  return {
    calls,
    decrypt: jest.fn(async (c: string | null | undefined) => {
      const plain = Buffer.from(String(c), 'base64').toString('utf8');
      calls.push(plain);
      if (opts.throwFor?.includes(plain)) throw new Error('KMS down');
      return plain;
    }),
  };
}

describe('resolveInviteVerdicts', () => {
  it('convidável: devolve template e o número que recebe (o `phone`, sem WhatsApp)', async () => {
    const [v] = await resolveInviteVerdicts([row()], countingEnc());
    expect(v).toMatchObject({ allowed: true, templateSlug: 'ar_vacancy_match_complete', to: '+5491100000001' });
  });

  it('code_pre vence tudo e NÃO decifra', async () => {
    const enc = countingEnc();
    const [v] = await resolveInviteVerdicts([waRow('w', '+5491155550000', { code_pre: 'OPTED_OUT' })], enc);
    expect(v).toMatchObject({ allowed: false, code: 'OPTED_OUT' });
    expect(enc.calls).toHaveLength(0);
  });

  it('C2 julga o número que RECEBE: WhatsApp +55 com phone +54 → NOT_AR_CONTACT; controle +54 → convidável com to = WhatsApp', async () => {
    const enc = countingEnc();
    const [bad, ok] = await resolveInviteVerdicts(
      [waRow('a', '+5511999990000'), waRow('b', '+5491155550000')], enc);
    expect(bad).toMatchObject({ allowed: false, code: 'NOT_AR_CONTACT' });
    expect(ok).toMatchObject({ allowed: true, to: '+5491155550000' });
  });

  it('sem WhatsApp: C2 lê o `phone` (phone_ar_plain)', async () => {
    const [v] = await resolveInviteVerdicts([row({ phone_ar_plain: false, phone: '+5511999990000' })], countingEnc());
    expect(v).toMatchObject({ allowed: false, code: 'NOT_AR_CONTACT' });
  });

  it('country diferente de AR → NOT_AR_CONTACT mesmo com número +54', async () => {
    const [v] = await resolveInviteVerdicts([row({ country_ar: false })], countingEnc());
    expect(v).toMatchObject({ allowed: false, code: 'NOT_AR_CONTACT' });
  });

  it('cifra que decifra para vazio e sem phone → PHONE_UNREADABLE (dado), não VERDICT_UNAVAILABLE (infra)', async () => {
    const enc = { decrypt: jest.fn().mockResolvedValue('') };
    const [v] = await resolveInviteVerdicts([row({ has_wa: true, whatsapp_phone_encrypted: 'x', phone: null })], enc);
    expect(v).toMatchObject({ allowed: false, code: 'PHONE_UNREADABLE' });
  });

  it('CA-24: KMS lança → VERDICT_UNAVAILABLE, nunca cai no phone; a falha é por linha', async () => {
    const enc = countingEnc({ throwFor: ['+5491155550000'] });
    const [boom, fine] = await resolveInviteVerdicts(
      [waRow('boom', '+5491155550000'), waRow('fine', '+5491166660000')], enc);
    expect(boom).toMatchObject({ allowed: false, code: 'VERDICT_UNAVAILABLE' });
    expect(fine).toMatchObject({ allowed: true, to: '+5491166660000' });
  });

  it('code_post só vale depois da C2 e leva `until` em ISO', async () => {
    const until = new Date('2026-12-05T10:00:00Z');
    const [v] = await resolveInviteVerdicts([row({ code_post: 'ALREADY_INVITED', until })], countingEnc());
    expect(v).toMatchObject({ allowed: false, code: 'ALREADY_INVITED', until: until.toISOString() });
    const [c2] = await resolveInviteVerdicts([row({ code_post: 'ALREADY_INVITED', country_ar: false })], countingEnc());
    expect(c2).toMatchObject({ code: 'NOT_AR_CONTACT' });
  });

  it('CA-25: teto de decifrações por request — a linha que passa do teto sai VERDICT_UNAVAILABLE sem decifrar', async () => {
    const enc = countingEnc();
    const out = await resolveInviteVerdicts([waRow('a', '+5491100000011'), waRow('b', '+5491100000022')], enc, { decryptCap: 1 });
    expect(enc.calls).toHaveLength(1);
    expect(out[0]).toMatchObject({ allowed: true });
    expect(out[1]).toMatchObject({ allowed: false, code: 'VERDICT_UNAVAILABLE' });
  });

  it('CA-25: o mesmo workerId 2× na entrada = 1 decifração (memo)', async () => {
    const enc = countingEnc();
    await resolveInviteVerdicts([waRow('a', '+5491100000011'), waRow('a', '+5491100000011')], enc);
    expect(enc.calls).toHaveLength(1);
  });

  it('B13: o memo NÃO é global ao módulo — 2 chamadas seguidas com o mesmo workerId = 2 decifrações', async () => {
    const enc = countingEnc();
    await resolveInviteVerdicts([waRow('same', '+5491100000011')], enc);
    await resolveInviteVerdicts([waRow('same', '+5491100000011')], enc);
    expect(enc.calls).toHaveLength(2);
  });

  it('memo explícito divide a decifração entre chamadas da MESMA request (lista + meta, 107)', async () => {
    const enc = countingEnc();
    const memo = new Map();
    await resolveInviteVerdicts([waRow('same', '+5491100000011')], enc, { memo });
    await resolveInviteVerdicts([waRow('same', '+5491100000011')], enc, { memo });
    expect(enc.calls).toHaveLength(1);
  });

  it('decifra em lotes de DECRYPT_BATCH (50): 120 linhas → 120 decifrações, no máximo 50 em voo', async () => {
    let inFlight = 0, peak = 0;
    const enc = { decrypt: jest.fn(async (c: string | null | undefined) => {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight--;
      return Buffer.from(String(c), 'base64').toString('utf8');
    }) };
    const rows = Array.from({ length: 120 }, (_, i) => waRow(`w${i}`, '+5491100000011'));
    const out = await resolveInviteVerdicts(rows, enc, { decryptCap: 500 });
    expect(enc.decrypt).toHaveBeenCalledTimes(120);
    expect(peak).toBeLessThanOrEqual(50);
    expect(out.every((v) => v.allowed)).toBe(true);
  });

  it('não loga telefone (CA-22): nenhum texto capturado contém o número', async () => {
    const spy = [jest.spyOn(console, 'log'), jest.spyOn(console, 'warn'), jest.spyOn(console, 'error'), jest.spyOn(console, 'info')];
    const plain = '+5491155559876';
    await resolveInviteVerdicts([waRow('a', plain), waRow('b', '+5491100001111')], countingEnc({ throwFor: ['+5491100001111'] }));
    const text = spy.flatMap((s) => s.mock.calls.flat()).map(String).join('\n');
    expect(text).not.toContain('9876');
    expect(text).not.toContain('1111');
    spy.forEach((s) => s.mockRestore());
  });
});

describe('assertVacancyInviteAllowed — invólucro de 1 query', () => {
  it('faz UMA query com o modo e as janelas como parâmetros', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [row()] });
    const r = await assertVacancyInviteAllowed({ query } as unknown as Pool, 'w-1', 'job-1', { mode: 'resend', enc: countingEnc() });
    expect(r.allowed).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(String(sql)).toContain("'resend' = 'resend'");
    expect(params.slice(0, 2)).toEqual(['w-1', 'job-1']);
  });

  it('prestador inexistente (0 linhas) → notFound, nunca convidável', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    const r = await assertVacancyInviteAllowed({ query } as unknown as Pool, 'x', 'job-1', { enc: countingEnc() });
    expect(r).toMatchObject({ allowed: false, notFound: true });
  });
});

describe('expressões SQL', () => {
  const p = { cooldownDaysParam: '$3', maxUnansweredParam: '$4', resendHoursParam: '$5' };
  it('inviteVerdictSql não contém `undefined` (constante importada por ciclo viraria "undefined")', () => {
    for (const mode of ['invite', 'resend'] as const) {
      expect(inviteVerdictSql('$1', '$2', mode, p)).not.toContain('undefined');
      expect(inviteVerdictSql('$1', '$2', mode, { ...p, excludeOutboxIdParam: '$6' })).toContain("o.id <> $6");
    }
  });
  it('o modo é validado (nunca entra texto livre no SQL)', () => {
    expect(() => inviteVerdictSql('$1', '$2', "x'; DROP" as never, p)).toThrow();
  });
  it('DF-18: a janela do reenvio lê a falha ambígua da outbox além dos logs `sent`', () => {
    const sql = resendCooldownUntilSql('wja.worker_id', 'wja.job_posting_id', '$2');
    expect(sql).toContain("o.status = 'failed'");
    expect(sql).toContain("unknown outcome:");
    expect(sql).toContain('whatsapp_bulk_dispatch_logs');
    expect(sql).not.toContain('undefined');
  });
  it('códigos: lista fechada e sem repetição', () => {
    expect(new Set(VACANCY_INVITE_CODES).size).toBe(VACANCY_INVITE_CODES.length);
    expect(VACANCY_INVITE_CODES).toEqual(expect.arrayContaining(['NOT_AR_CONTACT', 'NO_VERIFIABLE_LINK', 'INVITE_IN_PROGRESS', 'PHONE_UNREADABLE', 'VERDICT_UNAVAILABLE']));
  });
});
