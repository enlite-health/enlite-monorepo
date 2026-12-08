/** `reportStatusOf` (DC-2, design §9.3): as 5 faixas e as fronteiras. Pura; o teste passa `now` explícito. */
import { ACCEPT_AFTER_DUE_DAYS, DUE_AFTER_GUARD_HOURS, PENDING_AFTER_CLOSE_HOURS, ReportDue, reportStatusOf, type ReportStatus } from '../DailyReport';

const HOUR = 3_600_000;
const guardEndsAt = new Date('2026-11-20T12:00:00.000Z');
const acceptUntil = ReportDue.of(guardEndsAt).acceptUntil;
const closedAt = new Date(guardEndsAt.getTime() + 10 * 60_000); // saída 10 min depois do fim da guarda
const plus4h = new Date(closedAt.getTime() + PENDING_AFTER_CLOSE_HOURS * HOUR);
const at = (d: Date, deltaMs = 0): Date => new Date(d.getTime() + deltaMs);

const status = (over: Partial<{ closedAt: Date | null; now: Date; submitted: boolean }>): ReportStatus =>
  reportStatusOf({ closedAt, guardEndsAt, now: plus4h, submitted: false, ...over });

describe('reportStatusOf — 5 faixas e fronteiras', () => {
  it('constantes do desenho: 4 h após a saída; a janela de aceite é a da ReportDue (24 h + 7 dias)', () => {
    expect(PENDING_AFTER_CLOSE_HOURS).toBe(4);
    expect(acceptUntil.getTime() - guardEndsAt.getTime()).toBe((DUE_AFTER_GUARD_HOURS + ACCEPT_AFTER_DUE_DAYS * 24) * HOUR);
  });

  it.each<[string, Partial<{ closedAt: Date | null; now: Date; submitted: boolean }>, ReportStatus]>([
    ['sem saída (guarda não fechada) → NOT_CLOSED', { closedAt: null }, 'NOT_CLOSED'],
    ['saída + 4 h − 1 ms → WITHIN_GRACE', { now: at(plus4h, -1) }, 'WITHIN_GRACE'],
    ['saída + 4 h EXATA → PENDING (fronteira inclusiva)', { now: plus4h }, 'PENDING'],
    ['saída + 4 h + 1 ms → PENDING', { now: at(plus4h, 1) }, 'PENDING'],
    ['exatamente acceptUntil → ainda PENDING', { now: acceptUntil }, 'PENDING'],
    ['acceptUntil + 1 ms → EXPIRED', { now: at(acceptUntil, 1) }, 'EXPIRED'],
    ['enviado, ainda na carência → SUBMITTED', { submitted: true, now: at(closedAt, HOUR) }, 'SUBMITTED'],
    ['enviado, sem saída registrada → SUBMITTED vence NOT_CLOSED', { submitted: true, closedAt: null }, 'SUBMITTED'],
    ['enviado, depois de vencida a janela → SUBMITTED vence EXPIRED', { submitted: true, now: at(acceptUntil, 1) }, 'SUBMITTED'],
    ['sem saída e janela vencida → NOT_CLOSED (a ordem da tabela: saída antes do vencimento)', { closedAt: null, now: at(acceptUntil, 1) }, 'NOT_CLOSED'],
  ])('%s', (_nome, over, esperado) => {
    expect(status(over)).toBe(esperado);
  });

  it('as 5 faixas aparecem (nenhuma regra da tabela é código morto)', () => {
    const vistas = new Set<ReportStatus>([
      status({ submitted: true }), status({ closedAt: null }), status({ now: at(acceptUntil, 1) }), status({ now: plus4h }), status({ now: at(plus4h, -1) }),
    ]);
    expect([...vistas].sort()).toEqual(['EXPIRED', 'NOT_CLOSED', 'PENDING', 'SUBMITTED', 'WITHIN_GRACE']);
  });

  it('a saída, não o fim da guarda, é a âncora das 4 h (saída tardia adia o pendente)', () => {
    const saidaTardia = at(closedAt, 5 * HOUR);
    expect(status({ closedAt: saidaTardia, now: plus4h })).toBe('WITHIN_GRACE');
    expect(status({ closedAt: saidaTardia, now: at(saidaTardia, PENDING_AFTER_CLOSE_HOURS * HOUR) })).toBe('PENDING');
  });
});
