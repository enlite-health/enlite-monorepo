import { buenosAiresDate, reportSubject, reportTotals, weekWindow, type EnquadreWeeklyReport } from '../enquadreWeeklyReport';

/** Semana de dom 29/11/2026 a sáb 05/12/2026 (BA = UTC-3, sem horário de verão). */
describe('weekWindow + buenosAiresDate (spec 112, aceite 2)', () => {
  const weekOf = (instantIso: string) => weekWindow(buenosAiresDate(new Date(instantIso)));

  it('sábado 23h59 em BA ainda é a semana que começou no domingo anterior', () => {
    expect(weekOf('2026-12-06T02:59:00Z')).toEqual({
      start: '2026-11-29',
      end: '2026-12-05',
      days: ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'],
    });
  });

  it('domingo 00h00 em BA abre a semana nova', () => {
    expect(weekOf('2026-12-06T03:00:00Z').start).toBe('2026-12-06');
  });

  it('instante UTC que já é domingo em UTC, mas ainda sábado em BA, fica na semana anterior', () => {
    // 01h UTC de domingo 06/12 = 22h de sábado 05/12 em BA.
    expect(buenosAiresDate(new Date('2026-12-06T01:00:00Z'))).toBe('2026-12-05');
    expect(weekOf('2026-12-06T01:00:00Z').start).toBe('2026-11-29');
  });

  it('o próprio domingo é o início; data inválida é recusada', () => {
    expect(weekWindow('2026-11-29').start).toBe('2026-11-29');
    expect(() => weekWindow('2026-13-40')).toThrow();
    expect(() => weekWindow('29/11/2026')).toThrow();
    expect(() => weekWindow('2026-02-30')).toThrow();
  });
});

describe('reportTotals + reportSubject', () => {
  const r: EnquadreWeeklyReport = {
    weekStart: '2026-11-29',
    generatedAt: '03/12/2026 18:10',
    days: [
      { day: '2026-11-30', events: 2, invited: 5, selected: 1, quickResponse: 0, rejected: 1, returned: 1 },
      { day: '2026-12-01', events: 1, invited: 3, selected: 0, quickResponse: 1, rejected: 0, returned: 0 },
    ],
    invitations: [{ day: '2026-11-30', hour: 9, count: 4 }, { day: '2026-12-01', hour: 15, count: 2 }],
    links: [{ day: '2026-11-30', hour: 10, count: 3, channel: 'whatsapp' }],
    linkPostings: 1,
  };

  it('soma por bloco', () => {
    expect(reportTotals(r)).toEqual({ events: 3, invited: 8, invitations: 6, links: 3 });
  });

  it('assunto com a semana dd/mm a dd/mm e os convocados', () => {
    expect(reportSubject(r)).toBe('Enquadres — semana 29/11 a 05/12 · 8 convocados');
  });
});
