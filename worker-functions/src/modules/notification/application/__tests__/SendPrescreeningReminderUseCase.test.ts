/**
 * SendPrescreeningReminderUseCase (spec 120 T608/T613) — unitário com dublês das PORTAS.
 * Provas: push primeiro e WhatsApp só de reserva; guarda is_test; guarda de elegibilidade (opt-out etc.) vem de
 * reminderRecipientGuardsSql. Canal real: nenhum (messaging e push são dublês; banco é um roteador de SQL em memória).
 * O comportamento contra Postgres real vive em tests/e2e/prescreening-reminder-route-120.e2e.test.ts.
 */
import type { Pool } from 'pg';
import { Result } from '@shared/utils/Result';
import type { IMessagingService } from '../../domain/IMessagingService';
import type { IReminderPush, ReminderPushOutcome } from '../../domain/ReminderPush';
import { SendPrescreeningReminderUseCase, PRESCREENING_REMINDER_SLUG } from '../SendPrescreeningReminderUseCase';
import { reminderRecipientGuardsSql } from '../reminderRecipientGuards';
import { acquireDailyReminderLock } from '../dailyReminderLock';

jest.mock('@shared/logging', () => ({
  logger: { child: jest.fn().mockReturnValue({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  reportError: jest.fn(),
}));
jest.mock('../dailyReminderLock', () => ({ ...jest.requireActual('../dailyReminderLock'), acquireDailyReminderLock: jest.fn() }));
jest.mock('@shared/messaging/WorkerMessageAuditRepository', () => ({
  WorkerMessageAuditRepository: jest.fn().mockImplementation(() => ({ record: jest.fn().mockResolvedValue(undefined) })),
  isWorkerStatusAtDispatch: () => true,
}));

const WORKER = '00000000-0000-4000-8000-000000000001';
const JOB = '00000000-0000-4000-8000-0000000000aa';

interface Scenario { isTest?: boolean; contentSid?: string | null; eligible?: boolean }

describe('SendPrescreeningReminderUseCase', () => {
  let calls: string[];
  let sqls: string[];
  let sendWhatsApp: jest.Mock;
  let sendToActiveDevice: jest.Mock;

  function build(sc: Scenario, pushOutcome: ReminderPushOutcome | Error, withPush = true) {
    const db = {
      query: jest.fn(async (sql: string) => {
        sqls.push(sql);
        if (sql.includes('SELECT COALESCE(is_test')) return { rows: [{ is_test: !!sc.isTest }] };
        if (sql.includes('FROM message_templates')) return { rows: [{ content_sid: sc.contentSid === undefined ? 'HXinventado' : sc.contentSid }] };
        if (sql.includes('FROM workers w')) return { rows: sc.eligible === false ? [] : [{ status: 'REGISTERED', phone: '+540000000000' }] };
        if (sql.includes('DELETE FROM worker_reminder_state')) { calls.push('release'); return { rows: [] }; }
        return { rows: [] };
      }),
    } as unknown as Pool;
    sendToActiveDevice = jest.fn(async () => {
      calls.push('push');
      if (pushOutcome instanceof Error) throw pushOutcome;
      return pushOutcome;
    });
    sendWhatsApp = jest.fn(async (o: { to: string }) => {
      calls.push('whatsapp');
      return Result.ok({ externalId: 'SMstub', status: 'queued', to: o.to });
    });
    const messaging = { sendWhatsApp, sendWithContentSid: jest.fn() } as unknown as IMessagingService;
    const push: IReminderPush | undefined = withPush ? { sendToActiveDevice } : undefined;
    const resolveName = jest.fn(async () => ({ worker_name: 'Persona Inventada' }));
    return new SendPrescreeningReminderUseCase(db, messaging, resolveName, push);
  }

  const input = { sessionId: 's1', workerId: WORKER, jobPostingId: JOB };

  beforeEach(() => {
    calls = [];
    sqls = [];
    (acquireDailyReminderLock as jest.Mock).mockReset().mockResolvedValue(true);
  });

  it('is_test: pula com reason is_test, sem trava, sem push, sem WhatsApp', async () => {
    const uc = build({ isTest: true }, 'sent');
    await expect(uc.execute({ ...input, whatsappAllowed: true })).resolves.toEqual({ skipped: true, reason: 'is_test' });
    expect(acquireDailyReminderLock).not.toHaveBeenCalled();
    expect(sendToActiveDevice).not.toHaveBeenCalled();
    expect(sendWhatsApp).not.toHaveBeenCalled();
  });

  it('não elegível (guardas, ex. opt-out): pula e a query de elegibilidade leva o fragmento único de guardas', async () => {
    const uc = build({ eligible: false }, 'sent');
    await expect(uc.execute({ ...input, whatsappAllowed: true })).resolves.toEqual({ skipped: true, reason: 'not_eligible' });
    const eligSql = sqls.find((s) => s.includes('FROM workers w'))!;
    expect(eligSql).toContain(reminderRecipientGuardsSql());
    expect(reminderRecipientGuardsSql()).toContain('messaging_opt_out');
    expect(acquireDailyReminderLock).not.toHaveBeenCalled();
    expect(sendToActiveDevice).not.toHaveBeenCalled();
    expect(sendWhatsApp).not.toHaveBeenCalled();
  });

  it('push enviado: canal push e o WhatsApp NÃO é usado', async () => {
    const uc = build({}, 'sent');
    await expect(uc.execute({ ...input, whatsappAllowed: true })).resolves.toEqual({ skipped: false, status: 'sent', channel: 'push' });
    expect(calls).toEqual(['push']);
  });

  it('sem aparelho: WhatsApp de reserva DEPOIS do push, com o template e o canal twilio', async () => {
    const uc = build({}, 'no_device');
    await expect(uc.execute({ ...input, whatsappAllowed: true })).resolves.toEqual({ skipped: false, status: 'sent', channel: 'whatsapp' });
    expect(calls).toEqual(['push', 'whatsapp']);
    expect(sendWhatsApp).toHaveBeenCalledWith(expect.objectContaining({ templateSlug: PRESCREENING_REMINDER_SLUG, channel: 'twilio' }));
  });

  it('push recusado em definitivo + WhatsApp possível: cai no WhatsApp (nesta ordem)', async () => {
    const uc = build({}, 'failed');
    await expect(uc.execute({ ...input, whatsappAllowed: true })).resolves.toMatchObject({ skipped: false, channel: 'whatsapp' });
    expect(calls).toEqual(['push', 'whatsapp']);
  });

  it('sem aparelho e sem aceite do aviso: no_channel, solta a trava e não envia WhatsApp', async () => {
    const uc = build({}, 'no_device');
    await expect(uc.execute({ ...input, whatsappAllowed: false })).resolves.toEqual({ skipped: true, reason: 'no_channel' });
    expect(calls).toEqual(['push', 'release']);
  });

  it('template sem content_sid (WABA não aprovado): nunca cai em texto livre', async () => {
    const uc = build({ contentSid: null }, 'no_device');
    await expect(uc.execute({ ...input, whatsappAllowed: true })).resolves.toEqual({ skipped: true, reason: 'template_not_approved' });
    expect(sendWhatsApp).not.toHaveBeenCalled();
  });

  it('já enviado hoje (trava negada): não envia por canal nenhum', async () => {
    (acquireDailyReminderLock as jest.Mock).mockResolvedValue(false);
    const uc = build({}, 'sent');
    await expect(uc.execute({ ...input, whatsappAllowed: true })).resolves.toEqual({ skipped: true, reason: 'already_sent_today' });
    expect(sendToActiveDevice).not.toHaveBeenCalled();
    expect(sendWhatsApp).not.toHaveBeenCalled();
  });

  it('push com falha transitória e sem WhatsApp: solta a trava e lança (o Cloud Task repete)', async () => {
    const uc = build({}, 'transient');
    await expect(uc.execute({ ...input, whatsappAllowed: false })).rejects.toThrow('reminder_push_transient_failure');
    expect(calls).toEqual(['push', 'release']);
  });
});
