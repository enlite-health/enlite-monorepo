/**
 * Spec 106, DF-6 / CA-5: o convite de apresentação LÊ a régua D217 dos fragmentos únicos (verifiableLinkSql) — nunca uma cópia.
 * O predicado em si é provado contra Postgres real em tests/e2e/invite-verdict-contract.integration.test.ts.
 */
import * as fs from 'fs';
import * as path from 'path';
jest.mock('../../../../shared/logging', () => ({
  logger: { child: jest.fn(() => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() })), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  reportError: jest.fn(),
}));
import { InvitePresentationMeetingUseCase } from '../InvitePresentationMeetingUseCase';
import { hasLinkSql, phoneArSql } from '../../../../shared/database/verifiableLinkSql';

describe('InvitePresentationMeetingUseCase lê a régua dos fragmentos', () => {
  it('o SELECT do prestador contém, byte a byte, hasLinkSql e phoneArSql', async () => {
    const q = jest.fn().mockResolvedValue({ rows: [] });
    await new InvitePresentationMeetingUseCase({ query: q, connect: jest.fn() } as never, {} as never, {} as never)
      .execute({ workerId: 'w1', jobPostingId: 'j1', actorUid: 's', source: 'kanban' }).catch(() => undefined);
    const sql = String(q.mock.calls[0][0]);
    expect(sql).toContain(hasLinkSql('w'));
    expect(sql).toContain(phoneArSql('w.phone'));
  });

  it('o literal `enlite.import` saiu do caso de uso e vive no fragmento (CA-5)', () => {
    const uc = fs.readFileSync(path.resolve(__dirname, '../InvitePresentationMeetingUseCase.ts'), 'utf8');
    const frag = fs.readFileSync(path.resolve(__dirname, '../../../../shared/database/verifiableLinkSql.ts'), 'utf8');
    expect((uc.match(/enlite\.import/g) ?? []).length).toBe(0);
    expect((frag.match(/enlite\.import/g) ?? []).length).toBeGreaterThanOrEqual(1);
  });
});
