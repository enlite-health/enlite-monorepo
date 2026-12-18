import { DateTime } from 'luxon';

// DF-10: janela de envio 8 h–21 h no fuso do país da vaga (AR / BR).
// Domínio puro: sem data atual, sem I/O; o instante vem do chamador.
const OPEN_HOUR = 8;
const CLOSE_HOUR = 21;

const at8 = (d: DateTime<boolean>): DateTime<boolean> => d.startOf('day').set({ hour: OPEN_HOUR });

/** Próximo instante em que se pode enviar: dentro de 8–21 h fica; fora vai para as 8 h seguintes. */
export function nextSendableAt(at: Date, tz: string): Date {
  const t = DateTime.fromJSDate(at, { zone: tz });
  if (t.hour < OPEN_HOUR) return at8(t).toJSDate();
  if (t.hour >= CLOSE_HOUR) return at8(t.plus({ days: 1 })).toJSDate();
  return at;
}

/** Prazo = `minutes` contados só dentro da janela 8–21 h. Termina às 21:00 em ponto fica em 21:00. */
export function businessDeadline(start: Date, minutes: number, tz: string): Date {
  let cur: DateTime<boolean> = DateTime.fromJSDate(nextSendableAt(start, tz), { zone: tz });
  let left = minutes;
  for (;;) {
    const close = cur.startOf('day').set({ hour: CLOSE_HOUR });
    const room = close.diff(cur, 'minutes').minutes;
    if (left <= room) return cur.plus({ minutes: left }).toJSDate();
    left -= room;
    cur = at8(cur.plus({ days: 1 }));
  }
}
