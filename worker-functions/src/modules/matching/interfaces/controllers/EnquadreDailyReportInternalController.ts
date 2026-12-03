import { Request, Response } from 'express';
import { z } from 'zod';
import { logger, reportError } from '@shared/logging';
import { buenosAiresDate } from '../../domain/enquadreWeeklyReport';
import { SendEnquadreDailyReportUseCase } from '../../application/SendEnquadreDailyReportUseCase';
import { PgEnquadreReportReader } from '../../infrastructure/PgEnquadreReportReader';
import { EmailReportMailer } from '../../infrastructure/EmailReportMailer';

/** Composição real. Só aqui os adapters encontram o caso de uso. */
export function buildSendEnquadreDailyReportUseCase(): SendEnquadreDailyReportUseCase {
  return new SendEnquadreDailyReportUseCase(new PgEnquadreReportReader(), new EmailReportMailer());
}

const bodySchema = z
  .object({
    to: z.array(z.string().email()).min(1).max(5),
    dryRun: z.boolean().optional(),
    referenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`))).optional(),
  })
  .strict();

/**
 * POST /api/internal/reports/enquadres-diario (spec 112) — atrás de `internalAuthMiddleware` (`X-Internal-Secret`) e
 * `systemContextMiddleware('job:reports-enquadres-diario')` na montagem. Chamado pelo Cloud Scheduler de prd às 18h10 BA.
 * `dryRun` devolve `{ html, totals }` sem tocar o SendGrid. Fora do dry run, um e-mail por destinatário. Log e resposta
 * só com contagens: nunca o destinatário.
 */
export class EnquadreDailyReportInternalController {
  private useCaseMemo?: Pick<SendEnquadreDailyReportUseCase, 'execute'>;

  /** Sem `useCase` a composição real é montada na 1ª chamada (nunca no import: não toca pool no boot). */
  constructor(
    useCase?: Pick<SendEnquadreDailyReportUseCase, 'execute'>,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.useCaseMemo = useCase;
  }

  async handle(req: Request, res: Response): Promise<void> {
    const body = bodySchema.safeParse(req.body ?? {});
    if (!body.success) {
      res.status(400).json({ error: 'invalid_body' }); // nunca ecoa o que veio (traz e-mail)
      return;
    }
    const dryRun = body.data.dryRun === true;
    try {
      const out = await (this.useCaseMemo ??= buildSendEnquadreDailyReportUseCase()).execute({
        to: body.data.to,
        referenceDate: body.data.referenceDate ?? buenosAiresDate(this.clock()),
        dryRun,
      });
      logger.info({ msg: '[reports/enquadres-diario] done', dryRun, sent: out.sent, ...out.totals });
      res.status(200).json(dryRun ? { html: out.html, totals: out.totals, sent: 0 } : { totals: out.totals, sent: out.sent });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      reportError(error, { source: 'EnquadreDailyReportInternalController:handle' });
      res.status(500).json({ error: 'Internal server error' });
    }
  }
}
