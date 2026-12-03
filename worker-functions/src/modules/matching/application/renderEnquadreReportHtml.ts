import { ddmm, reportTotals, weekWindow, type EnquadreWeeklyReport, type HourCell } from '../domain/enquadreWeeklyReport';

/**
 * HTML do e-mail do relatório de enquadres (spec 112). Porta o layout do script `relatorio-enquadres` do ebrain, com uma
 * diferença deliberada: TODO estilo é inline. O Gmail às vezes corta o `<style>` do `<head>` (spec 112, Riscos). Sem JS.
 * Só números e nomes de canal entram aqui; tudo que vem do banco passa por `esc`.
 */

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const CHANNELS = ['whatsapp', 'facebook', 'instagram', 'linkedin', 'site'];
const MUTED = '#6b7280';
const TEXT = '#1f2937';
const BLUE = '#1d4ed8';

const esc = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const dayLabel = (iso: string, i: number): string => `${WEEKDAYS[i]} ${ddmm(iso)}`;

function heat(n: number, max: number): string {
  if (!n) return '#f6f7f9';
  return `rgba(37,99,235,${(0.15 + (0.85 * n) / max).toFixed(2)})`;
}

const box = (inner: string): string =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;margin:0 0 16px 0">` +
  `<tr><td style="padding:20px 24px">${inner}</td></tr></table>`;

const h2 = (t: string): string => `<h2 style="font-size:16px;margin:0 0 4px 0;color:${TEXT}">${t}</h2>`;
const sub = (t: string): string => `<p style="color:${MUTED};font-size:13px;margin:0 0 12px 0">${t}</p>`;

/** Mapa dia × hora: linhas = dias, colunas = horas com dado (mínimo 7h–20h), e o total do dia. */
function hourMap(title: string, subtitle: string, cells: HourCell[], days: string[]): string {
  const byKey = new Map<string, number>();
  for (const c of cells) byKey.set(`${c.day}|${c.hour}`, (byKey.get(`${c.day}|${c.hour}`) ?? 0) + c.count);
  const hours = [...new Set([...cells.map((c) => c.hour), ...Array.from({ length: 14 }, (_, i) => i + 7)])].sort((a, b) => a - b);
  const max = Math.max(1, ...byKey.values());
  const th = `padding:6px 4px;text-align:center;font-size:12px;color:${MUTED};font-weight:500`;
  const head = `<tr><th style="${th}"></th>${hours.map((h) => `<th style="${th}">${h}h</th>`).join('')}<th style="${th}">Total</th></tr>`;
  const rows = days.map((d, i) => {
    let total = 0;
    const tds = hours.map((h) => {
      const n = byKey.get(`${d}|${h}`) ?? 0;
      total += n;
      const color = n && n / max > 0.5 ? '#ffffff' : TEXT;
      return `<td style="padding:6px 4px;text-align:center;font-size:12px;min-width:22px;border:2px solid #ffffff;background:${heat(n, max)};color:${color}">${n || ''}</td>`;
    });
    return `<tr><th style="padding:6px 8px 6px 0;text-align:left;white-space:nowrap;font-size:12px;font-weight:600;color:${TEXT}">${dayLabel(d, i)}</th>` +
      `${tds.join('')}<td style="padding:6px 4px;text-align:center;font-size:12px;font-weight:700;color:${TEXT}">${total}</td></tr>`;
  });
  return h2(title) + sub(subtitle) +
    `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${head}${rows.join('')}</table>`;
}

export function renderEnquadreReportHtml(r: EnquadreWeeklyReport): string {
  const w = weekWindow(r.weekStart);
  const totals = reportTotals(r);
  const byDay = new Map(r.days.map((d) => [d.day, d]));

  const cards: Array<[string, number]> = [
    ['Convocados nos encuadres da semana', totals.invited],
    ['Encuadres na semana', totals.events],
    ['Convocações feitas na semana', totals.invitations],
    ['Links de publicação criados', totals.links],
  ];
  const cardsHtml = cards
    .map(([label, v]) =>
      `<td width="25%" valign="top" style="background:#f6f7f9;border-radius:10px;padding:14px;border:4px solid #ffffff">` +
      `<div style="font-size:30px;font-weight:700;color:${BLUE}">${v}</div>` +
      `<div style="font-size:12px;color:#4b5563;margin-top:2px">${esc(label)}</div></td>`)
    .join('');

  const cell = 'padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;font-size:14px';
  const strong = `${cell};font-weight:700;color:${BLUE}`;
  const headTh = `${cell};color:${MUTED};font-weight:600;font-size:12px`;
  const cols = ['Encuadres', 'Convocados', 'Selecionados', 'Resposta rápida', 'Rechazados', 'Faltaram', 'Sem resultado'];
  const pending = (d: { invited: number; selected: number; quickResponse: number; rejected: number; returned: number }): number =>
    d.invited - d.selected - d.quickResponse - d.rejected - d.returned;
  const zero = { events: 0, invited: 0, selected: 0, quickResponse: 0, rejected: 0, returned: 0 };
  const sum = (k: keyof typeof zero): number => r.days.reduce((a, d) => a + d[k], 0);
  const all = { events: sum('events'), invited: sum('invited'), selected: sum('selected'), quickResponse: sum('quickResponse'), rejected: sum('rejected'), returned: sum('returned') };
  const row = (label: string, d: typeof zero, total = false): string => {
    const extra = total ? ';border-top:2px solid #9ca3af;font-weight:700' : '';
    return `<tr><th style="${cell};text-align:left;white-space:nowrap;font-weight:600${extra}">${label}</th>` +
      `<td style="${cell}${extra}">${d.events}</td><td style="${strong}${extra}">${d.invited}</td><td style="${cell}${extra}">${d.selected}</td>` +
      `<td style="${cell}${extra}">${d.quickResponse}</td><td style="${cell}${extra}">${d.rejected}</td><td style="${cell}${extra}">${d.returned}</td>` +
      `<td style="${cell}${extra}">${pending(d)}</td></tr>`;
  };
  const table = h2('Encuadres da semana, pelo dia do encuadre') +
    sub('Quantas pessoas estão convocadas para os encuadres que acontecem em cada dia. “Faltaram” = não se apresentaram e voltaram para a fila. “Sem resultado” = encuadre ainda aberto.') +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">` +
    `<tr><th style="${headTh}"></th>${cols.map((c) => `<th style="${headTh}">${c}</th>`).join('')}</tr>` +
    w.days.map((d, i) => row(dayLabel(d, i), byDay.get(d) ?? zero)).join('') +
    row('Semana', all, true) + '</table>';

  const perChannel = new Map<string, number>();
  for (const l of r.links) perChannel.set(l.channel ?? '?', (perChannel.get(l.channel ?? '?') ?? 0) + l.count);
  const channelOrder = [...CHANNELS, ...[...perChannel.keys()].filter((c) => !CHANNELS.includes(c)).sort()];
  const channels = channelOrder
    .filter((c) => perChannel.get(c))
    .map((c) => `${esc(c.charAt(0).toUpperCase() + c.slice(1))}: <b>${perChannel.get(c)}</b>`)
    .join(' · ');

  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Enquadres — semana ${ddmm(w.start)} a ${ddmm(w.end)}</title></head>
<body style="margin:0;padding:0;background:#eef1f5;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:${TEXT}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f5"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:980px"><tr><td>
${box(`<h1 style="font-size:22px;margin:0 0 4px 0;color:${TEXT}">Enquadres — semana de ${ddmm(w.start)} (dom) a ${ddmm(w.end)}/${w.end.slice(0, 4)} (sáb)</h1>` +
  sub(`Horário de Buenos Aires · dados de produção de ${esc(r.generatedAt)}`) +
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>${cardsHtml}</tr></table>`)}
${box(table)}
${box(hourMap('Convocações por hora', 'Quando a equipe adicionou convocados (para qualquer encuadre, desta ou de outra semana).', r.invitations, w.days))}
${box(hourMap('Links de publicação de vacantes por hora', `Links curtos criados por canal, em ${r.linkPostings} vacante(s). ${channels}`, r.links, w.days) +
  `<p style="color:${MUTED};font-size:12px;margin:12px 0 0 0">O link do canal “site” não fica na trilha de auditoria e por isso não entra nesta contagem.</p>`)}
</td></tr></table>
</td></tr></table>
</body></html>`;
}
