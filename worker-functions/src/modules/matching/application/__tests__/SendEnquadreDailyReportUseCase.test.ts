import type { EnquadreWeeklyReport } from '../../domain/enquadreWeeklyReport';
import type { EnquadreReportReader, ReportMailer } from '../ports/EnquadreReportPorts';
import { SendEnquadreDailyReportUseCase } from '../SendEnquadreDailyReportUseCase';
import { renderEnquadreReportHtml } from '../renderEnquadreReportHtml';

const REPORT: EnquadreWeeklyReport = {
  weekStart: '2026-11-29',
  generatedAt: '03/12/2026 18:10',
  days: [
    { day: '2026-11-30', events: 2, invited: 7, selected: 1, quickResponse: 1, rejected: 2, returned: 1 },
    { day: '2026-12-02', events: 1, invited: 4, selected: 0, quickResponse: 0, rejected: 0, returned: 0 },
  ],
  invitations: [{ day: '2026-11-30', hour: 9, count: 5 }, { day: '2026-11-30', hour: 23, count: 1 }],
  links: [
    { day: '2026-12-01', hour: 10, count: 2, channel: 'whatsapp' },
    { day: '2026-12-01', hour: 10, count: 1, channel: '<b>x</b>' },
  ],
  linkPostings: 2,
};

const reader = (r = REPORT): EnquadreReportReader & { read: jest.Mock } => ({ read: jest.fn().mockResolvedValue(r) });
const mailer = (): ReportMailer & { send: jest.Mock } => ({ send: jest.fn().mockResolvedValue(undefined) });

describe('SendEnquadreDailyReportUseCase (spec 112)', () => {
  it('dry run lê a semana, devolve html e totais e NÃO chama o mailer', async () => {
    const rd = reader();
    const m = mailer();
    const out = await new SendEnquadreDailyReportUseCase(rd, m).execute({ to: ['a@example.test'], referenceDate: '2026-12-03', dryRun: true });
    expect(rd.read).toHaveBeenCalledWith('2026-12-03');
    expect(m.send).toHaveBeenCalledTimes(0);
    expect(out.sent).toBe(0);
    expect(out.totals).toEqual({ events: 3, invited: 11, invitations: 6, links: 3 });
    expect(out.html).toContain('Enquadres — semana de 29/11 (dom) a 05/12/2026 (sáb)');
  });

  it('fora do dry run envia UM e-mail por destinatário, com o assunto da semana', async () => {
    const m = mailer();
    const out = await new SendEnquadreDailyReportUseCase(reader(), m).execute({ to: ['a@example.test', 'b@example.test'], referenceDate: '2026-12-03', dryRun: false });
    expect(out.sent).toBe(2);
    expect(m.send.mock.calls.map((c) => c[0])).toEqual(['a@example.test', 'b@example.test']);
    expect(m.send.mock.calls[0][1]).toBe('Enquadres — semana 29/11 a 05/12 · 11 convocados');
    expect(m.send.mock.calls[0][2]).toBe(out.html);
  });

  it('falha do canal propaga (a rota vira 500 e o Scheduler re-tenta)', async () => {
    const m = mailer();
    m.send.mockRejectedValueOnce(new Error('sendgrid down'));
    await expect(new SendEnquadreDailyReportUseCase(reader(), m).execute({ to: ['a@example.test'], referenceDate: '2026-12-03', dryRun: false })).rejects.toThrow('sendgrid down');
  });
});

describe('renderEnquadreReportHtml (spec 112, aceite 5)', () => {
  const html = renderEnquadreReportHtml(REPORT);

  it('sem JS e sem <style>: todo estilo é inline (o Gmail corta o <style> do head)', () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/class="/);
  });

  it('linha de total: convocados, desfechos e sem resultado = convocados − desfechos', () => {
    // Semana: 3 encuadres, 11 convocados, 1 sel, 1 rápida, 2 rech, 1 faltaram, 6 sem resultado.
    const total = html.slice(html.indexOf('>Semana</th>'));
    const nums = [...total.matchAll(/<td[^>]*>(\d+)<\/td>/g)].slice(0, 7).map((m) => Number(m[1]));
    expect(nums).toEqual([3, 11, 1, 1, 2, 1, 6]);
  });

  it('os 7 dias da semana aparecem (dia sem encuadre = 0), e a hora fora de 7–20 entra no mapa', () => {
    for (const d of ['Dom 29/11', 'Seg 30/11', 'Ter 01/12', 'Qua 02/12', 'Qui 03/12', 'Sex 04/12', 'Sáb 05/12']) expect(html).toContain(d);
    expect(html).toContain('>23h</th>');
  });

  it('canal vindo do banco é escapado', () => {
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('Whatsapp: <b>2</b>');
  });
});
