/** Destinatários do alerta do informe pendente (DC-4): célula `daily_report_pending:receive` OU Acesso Master. Pool com dublê; nenhum grupo é tocado. */
import { DailyReportPendingRecipients } from '../DailyReportPendingRecipients';
import { PresenceAlertRecipients } from '../PresenceAlertRecipients';

type StaffRow = { uid: string; email: string | null; cells: string[] | null; master: boolean | null };
const pool = (staff: StaffRow[]) =>
  ({ query: jest.fn(async (sql: string) => (/FROM users u/.test(sql) ? { rows: staff } : { rows: [{ countries: ['AR'] }] })) }) as never;

const STAFF: StaffRow[] = [
  { uid: 'com-celula', email: 'c@example.test', cells: ['daily_report_pending:receive'], master: false },
  { uid: 'master-sem-celula', email: 'm@example.test', cells: [], master: true },
  { uid: 'so-presenca', email: 'p@example.test', cells: ['presence_alert:receive'], master: false },
  { uid: 'so-itinerario', email: 'i@example.test', cells: ['patient_itinerary:update'], master: false },
  { uid: 'cells-null', email: 'n@example.test', cells: null, master: null },
];

describe('DailyReportPendingRecipients', () => {
  it('staff com a célula → recebe; Master SEM a célula → recebe; staff sem nenhuma das duas (inclusive a célula de presença e cells=null) → não recebe', async () => {
    const r = await new DailyReportPendingRecipients(pool(STAFF)).resolve();
    expect(r.map((x) => x.uid)).toEqual(['com-celula', 'master-sem-celula']);
  });

  it('o resolvedor de presença segue com o comportamento de antes (a refatoração da consulta comum não o mudou)', async () => {
    const r = await new PresenceAlertRecipients(pool(STAFF)).resolve();
    expect(r.map((x) => x.uid)).toEqual(['master-sem-celula', 'so-presenca']);
  });

  it('quem não tem país efetivo fica de fora, mesmo com a célula', async () => {
    const semPais = { query: jest.fn(async (sql: string) => (/FROM users u/.test(sql) ? { rows: STAFF.slice(0, 1) } : { rows: [{ countries: [] }] })) } as never;
    expect(await new DailyReportPendingRecipients(semPais).resolve()).toEqual([]);
  });
});
