/**
 * WorkerDailyReportMeController — as 3 rotas do informe da guarda para o PRESTADOR (spec 092, design §Contrato HTTP).
 *   GET /api/workers/me/daily-report-scales    · GET /api/workers/me/daily-report-templates?from&to    · PUT /api/workers/me/daily-reports/:id
 * Identidade SÓ de `req.user.uid` (posto por `requireAuth()`). Sem lógica de negócio: valida a forma (zod), chama o use case, mapeia o erro.
 *
 * PRIVACIDADE: `narrative` e respostas são texto/dado clínico. Esta classe NUNCA os loga nem os devolve em erro. O log leva `reportId`,
 * contagem de respostas e o resultado; o erro inesperado passa por `toSafeError` (o `detail` do `pg` repete a linha — inclusive a narrativa).
 */
import type { Request, Response } from 'express';
import { logger, reportError, toSafeError } from '@shared/logging';
import { recordResourceAccess } from '@shared/audit/resourceAccessLog';
import { operationDateInZone } from '@shared/locale/operationDate';
import { AccountInactiveError } from '../../application/GetWorkerItineraryUseCase';
import type { GetScaleCatalogUseCase } from '../../application/dailyReport/GetScaleCatalogUseCase';
import { InvalidTemplateWindowError, type GetReportTemplatesUseCase } from '../../application/dailyReport/GetReportTemplatesUseCase';
import { PresenceUnavailableError } from '../../application/ports/PresenceReaderPort';
import { NarrativeEncryptionError } from '../../application/ports/DailyReportPort';
import type { SubmitDailyReportUseCase } from '../../application/dailyReport/SubmitDailyReportUseCase';
import { DailyReportConflictError, DailyReportError, OM_OPTION_CODES, type OmOptionCode, type ReportAnswer } from '../../domain/DailyReport';
import { issuePaths, reportIdParamSchema, submitDailyReportSchema, templatesQuerySchema, type SubmitDailyReportBody } from '../validators/dailyReportSchemas';

/** Mesma zona do "hoje" do itinerário do prestador (UTC−3, Buenos Aires). */
const TODAY_ZONE = 'America/Argentina/Buenos_Aires';

type AnswerBody = SubmitDailyReportBody['answers'][number];

/** A FORMA do fio decide o tipo: contagem (`countValue`), OM (`pickIds` presente ou opção-pai reservada) ou botões. Quem julga é o domínio. */
const ANSWER_OF: ReadonlyArray<readonly [(a: AnswerBody) => boolean, (a: AnswerBody) => ReportAnswer['answer']]> = [
  [(a) => a.optionCode === undefined, (a) => ({ kind: 'count', value: a.countValue as number })],
  [(a) => a.pickIds !== undefined || (OM_OPTION_CODES as readonly string[]).includes(a.optionCode as string),
    (a) => ({ kind: 'multi', optionCode: a.optionCode as OmOptionCode, pickIds: a.pickIds ?? [] })],
  [() => true, (a) => ({ kind: 'choice', optionCode: a.optionCode as string, reasonCode: a.reasonCode ?? null })],
];

function answersOf(body: SubmitDailyReportBody): ReportAnswer[] {
  return body.answers.map((a) => ({
    itemKind: a.objectiveId !== undefined ? 'objective' : 'activity',
    itemId: (a.objectiveId ?? a.activityId) as string,
    scaleCode: a.scaleCode,
    answer: (ANSWER_OF.find(([matches]) => matches(a)) as readonly [unknown, (a: AnswerBody) => ReportAnswer['answer']])[1](a),
  }));
}

export class WorkerDailyReportMeController {
  constructor(
    private readonly catalog: GetScaleCatalogUseCase,
    private readonly templates: GetReportTemplatesUseCase,
    private readonly submit: SubmitDailyReportUseCase,
  ) {}

  async getScales(req: Request, res: Response): Promise<void> {
    if (!req.user?.uid) return void res.status(401).json({ success: false, error: 'Unauthorized' });
    try {
      const view = await this.catalog.execute();
      const etag = `"${view.version}"`;
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) return void res.status(304).end();
      res.status(200).json({ version: view.version, scales: view.scales });
    } catch (err) {
      this.fail(res, err, 'getScales');
    }
  }

  async getTemplates(req: Request, res: Response): Promise<void> {
    const uid = req.user?.uid;
    if (!uid) return void res.status(401).json({ success: false, error: 'Unauthorized' });
    const q = templatesQuerySchema.safeParse(req.query);
    if (!q.success) return void res.status(400).json({ success: false, error: 'invalid_query', code: 'invalid_query', details: issuePaths(q.error) });
    try {
      const { items, planPatientIds } = await this.templates.execute({ uid, from: q.data.from, to: q.data.to, today: operationDateInZone(TODAY_ZONE, new Date()) });
      res.status(200).json({ items });
      await this.recordPlanDelivery(uid, planPatientIds);
    } catch (err) {
      this.fail(res, err, 'getTemplates');
    }
  }

  /** The app opens the plan offline, so what the server can record is the delivery: one line per patient (spec 133 B4). Never throws. */
  private async recordPlanDelivery(uid: string, patientIds: readonly string[]): Promise<void> {
    for (const resourceId of patientIds) {
      await recordResourceAccess({ operatorUid: uid, operatorRole: 'worker', resourceType: 'patient', resourceId, action: 'worker_sync_plan', origin: 'system' });
    }
  }

  async put(req: Request, res: Response): Promise<void> {
    const uid = req.user?.uid;
    if (!uid) return void res.status(401).json({ success: false, error: 'Unauthorized' });
    const id = reportIdParamSchema.safeParse(req.params.reportId);
    const body = submitDailyReportSchema.safeParse(req.body);
    if (!id.success || !body.success) {
      const details = [...(id.success ? [] : ['id']), ...(body.success ? [] : issuePaths(body.error))];
      return void res.status(400).json({ success: false, error: 'invalid_body', code: 'invalid_body', details });
    }
    const now = new Date();
    try {
      const outcome = await this.submit.execute({
        uid, reportId: id.data, occurrenceId: body.data.occurrenceId, ptiVersionId: body.data.ptiVersionId, narrative: body.data.narrative,
        narrativeSource: body.data.narrativeSource, deviceSubmittedAt: new Date(body.data.deviceSubmittedAt), appVersion: body.data.appVersion,
        answers: answersOf(body.data), now, today: operationDateInZone(TODAY_ZONE, now),
      });
      logger.info({ msg: 'daily_report_received', reportId: id.data, answers: body.data.answers.length, outcome });
      res.status(outcome === 'created' ? 201 : 200).json({ id: id.data });
    } catch (err) {
      this.fail(res, err, 'put', id.data);
    }
  }

  /** Mapeia o erro nomeado; o inesperado vira 500 SEM corpo de erro útil e SEM o `detail` do driver. */
  private fail(res: Response, err: unknown, op: string, reportId?: string): void {
    if (err instanceof AccountInactiveError) return void res.status(403).json({ code: 'ACCOUNT_INACTIVE' });
    if (err instanceof InvalidTemplateWindowError) return void res.status(400).json({ success: false, error: 'invalid_window', code: 'invalid_window' });
    if (err instanceof PresenceUnavailableError) {
      logger.warn({ msg: 'daily_report_presence_unavailable', reason: err.reason, ...(reportId ? { reportId } : {}) });
      return void res.status(503).json({ code: 'UPSTREAM_UNAVAILABLE' });
    }
    if (err instanceof NarrativeEncryptionError) {
      // KMS fora (cifrar ou decifrar o relato): falha de UPSTREAM retentável, nunca 500. Só a operação e o id; o texto e o ciphertext nunca saem.
      logger.warn({ msg: 'daily_report_narrative_kms_unavailable', operation: err.operation, ...(reportId ? { reportId } : {}) });
      return void res.status(503).json({ code: 'UPSTREAM_UNAVAILABLE' });
    }
    if (err instanceof DailyReportConflictError) return void res.status(409).json({ success: false, error: err.code, code: err.code });
    if (err instanceof DailyReportError) return void res.status(422).json({ success: false, error: err.code, code: err.code });
    reportError(toSafeError(err), { source: `WorkerDailyReportMeController:${op}`, ...(reportId ? { reportId } : {}) });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
}
