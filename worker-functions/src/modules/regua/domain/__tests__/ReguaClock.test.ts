import { businessDeadline, nextSendableAt } from '../ReguaClock';

const AR = 'America/Argentina/Buenos_Aires';
const BR = 'America/Sao_Paulo';
// AR e BR = UTC-3 o ano todo; 20:00 local = 23:00Z.
const iso = (d: Date) => d.toISOString();

describe('ReguaClock (DF-10, janela 8-21 h)', () => {
  it('E100: 20:00 AR + 4 h úteis atravessa a noite e vence 11:00 do dia seguinte', () => {
    const r = businessDeadline(new Date('2026-03-10T23:00:00Z'), 240, AR);
    expect(iso(r)).toBe('2026-03-11T14:00:00.000Z'); // 11:00 AR
  });

  it('E100: dentro da janela soma direto (10:00 + 4 h = 14:00)', () => {
    const r = businessDeadline(new Date('2026-03-10T13:00:00Z'), 240, AR);
    expect(iso(r)).toBe('2026-03-10T17:00:00.000Z');
  });

  it('E100: início fora da janela (22:30) começa a contar às 8:00 -> 12:00 do dia seguinte', () => {
    const r = businessDeadline(new Date('2026-03-11T01:30:00Z'), 240, AR);
    expect(iso(r)).toBe('2026-03-11T15:00:00.000Z'); // 12:00 AR
  });

  it('E100: prazo que termina exatamente às 21:00 fica em 21:00', () => {
    const r = businessDeadline(new Date('2026-03-10T20:00:00Z'), 240, AR); // 17:00 AR
    expect(iso(r)).toBe('2026-03-11T00:00:00.000Z');
  });

  it('E099: 22:30 vai para 08:00 do dia seguinte', () => {
    const r = nextSendableAt(new Date('2026-03-11T01:30:00Z'), AR);
    expect(iso(r)).toBe('2026-03-11T11:00:00.000Z'); // 08:00 AR dia 11
  });

  it('E099: 07:59 vai para 08:00 do mesmo dia', () => {
    const r = nextSendableAt(new Date('2026-03-10T10:59:00Z'), AR);
    expect(iso(r)).toBe('2026-03-10T11:00:00.000Z');
  });

  it('E099: 08:00 e 20:59 ficam como estão; 21:00 já é fora', () => {
    const a = new Date('2026-03-10T11:00:00Z');
    const b = new Date('2026-03-10T23:59:00Z');
    expect(nextSendableAt(a, AR)).toEqual(a);
    expect(nextSendableAt(b, AR)).toEqual(b);
    expect(iso(nextSendableAt(new Date('2026-03-11T00:00:00Z'), AR))).toBe('2026-03-11T11:00:00.000Z');
  });

  it('E099: virada de mês (31/01 22:00 AR -> 01/02 08:00 AR)', () => {
    const r = nextSendableAt(new Date('2026-02-01T01:00:00Z'), AR);
    expect(iso(r)).toBe('2026-02-01T11:00:00.000Z');
  });

  it('E100: virada de mês no prazo (31/01 20:00 AR + 4 h -> 01/02 11:00 AR)', () => {
    const r = businessDeadline(new Date('2026-01-31T23:00:00Z'), 240, AR);
    expect(iso(r)).toBe('2026-02-01T14:00:00.000Z');
  });

  it('E099: BR e AR coincidem (-03) na data fixa, e ambos divergem de UTC (fuso não ignorado)', () => {
    // 23:30Z = 20:30 local (dentro da janela) mas 23:30 em UTC (fora).
    const at = new Date('2026-03-10T23:30:00Z');
    expect(nextSendableAt(at, AR)).toEqual(at);
    expect(nextSendableAt(at, BR)).toEqual(at);
    expect(nextSendableAt(at, 'UTC').toISOString()).toBe('2026-03-11T08:00:00.000Z');
  });

  it('E099: 07:30Z = 04:30 local -> 08:00 local (11:00Z), não 08:00 UTC', () => {
    const r = nextSendableAt(new Date('2026-03-10T07:30:00Z'), BR);
    expect(iso(r)).toBe('2026-03-10T11:00:00.000Z');
  });
});
