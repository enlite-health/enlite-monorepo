import { Request, Response } from 'express';
import { selfUid } from '@shared/http/selfUid';
import { Pool } from 'pg';
import { InitWorkerUseCase } from '../../application/InitWorkerUseCase';
import { ProvisionCountryClaimUseCase } from '../../application/ProvisionCountryClaimUseCase';
import { createCountryClaim } from '../../infrastructure/createCountryClaim';
import type { ICountryClaimPort } from '../../ports/ICountryClaimPort';
import { accountCountryOf } from '../../domain/accountCountry';
import { APP_CHANNEL } from '../../domain/profileEditSource';
import type { AccountTyped } from '@modules/identity/domain/AccountType';
import { SaveQuizResponsesUseCase } from '../../application/SaveQuizResponsesUseCase';
import { SavePersonalInfoUseCase } from '../../application/SavePersonalInfoUseCase';
import { SaveServiceAreaUseCase } from '../../application/SaveServiceAreaUseCase';
import { SaveAvailabilityUseCase } from '../../application/SaveAvailabilityUseCase';
import { GetWorkerAvailabilityUseCase } from '../../application/GetWorkerAvailabilityUseCase';
import { GetWorkerProgressUseCase } from '../../application/GetWorkerProgressUseCase';
import { LookupWorkerByEmailUseCase } from '../../application/LookupWorkerByEmailUseCase';
import { reactivateOnActivity } from '../../application/ReactivateArchivedWorkerUseCase';
import { WorkerRepository } from '../../infrastructure/WorkerRepository';
import { PgPhoneVerificationRepository } from '../../infrastructure/PgPhoneVerificationRepository';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { QuizResponseRepository } from '../../infrastructure/QuizResponseRepository';
import { ServiceAreaRepository } from '../../infrastructure/ServiceAreaRepository';
import { AvailabilityRepository } from '../../infrastructure/AvailabilityRepository';
import { createOtpChallengePort } from '../../../../bootstrap/createOtpChallengePort';
import { markOtpStarted } from '@modules/auth/interfaces/routes/claimRoutes';
import {
  sendPersonalInfoFailure,
  withMissingFields,
  readFreshProgress,
} from './WorkerControllerV2Helpers';
import { logger, safeErrorFields } from '@shared/logging';
import { profileEditChannelOf } from '../middleware/appChannel';
import { PubSubClient } from '@shared/events/PubSubClient';

export class WorkerControllerV2 {
  private initWorkerUseCase: InitWorkerUseCase;
  private provisionCountryClaim: ProvisionCountryClaimUseCase;
  private saveQuizUseCase: SaveQuizResponsesUseCase;
  private savePersonalInfoUseCase: SavePersonalInfoUseCase;
  private saveServiceAreaUseCase: SaveServiceAreaUseCase;
  private saveAvailabilityUseCase: SaveAvailabilityUseCase;
  private getAvailabilityUseCase: GetWorkerAvailabilityUseCase;
  private getProgressUseCase: GetWorkerProgressUseCase;
  private lookupWorkerByEmailUseCase: LookupWorkerByEmailUseCase;

  constructor(countryClaim: ICountryClaimPort = createCountryClaim()) {
    const pubsub = new PubSubClient();
    const workerRepository = new WorkerRepository(pubsub);
    const quizRepository = new QuizResponseRepository();
    const serviceAreaRepository = new ServiceAreaRepository();
    const availabilityRepository = new AvailabilityRepository();

    this.initWorkerUseCase = new InitWorkerUseCase(workerRepository, createOtpChallengePort());
    this.provisionCountryClaim = new ProvisionCountryClaimUseCase(countryClaim);
    this.saveQuizUseCase = new SaveQuizResponsesUseCase(workerRepository, quizRepository);
    this.savePersonalInfoUseCase = new SavePersonalInfoUseCase(workerRepository, undefined, pubsub);
    this.saveServiceAreaUseCase = new SaveServiceAreaUseCase(workerRepository, serviceAreaRepository);
    this.saveAvailabilityUseCase = new SaveAvailabilityUseCase(workerRepository, availabilityRepository);
    this.getAvailabilityUseCase = new GetWorkerAvailabilityUseCase(workerRepository, availabilityRepository);
    this.getProgressUseCase = new GetWorkerProgressUseCase(workerRepository, new PgPhoneVerificationRepository(DatabaseConnection.getInstance().getPool()));
    this.lookupWorkerByEmailUseCase = new LookupWorkerByEmailUseCase(workerRepository);
  }

  async initWorker(req: Request, res: Response): Promise<void> {
    try {
      // H2 (D650): identidade SÓ do token. `authUid`/`email` do body nunca decidem
      // quem é o prestador — antes, qualquer um sem login lia a ficha de um uid,
      // trocava o auth_uid de uma ficha pelo e-mail e disparava OTP ao telefone dela.
      const tokenUser = (req as Request & { user?: { uid?: string; email?: string; emailVerified?: boolean } & AccountTyped }).user;
      const authUid = tokenUser?.uid;
      const email = tokenUser?.email;
      // DP-20: posse do e-mail SÓ do token verificado; `emailVerified` no body é ignorado.
      const emailVerified = tokenUser?.emailVerified === true;
      const { phone, whatsappPhone, lgpdOptIn, country } = req.body;

      if (!authUid) {
        res.status(401).json({ success: false, error: 'Authentication required' });
        return;
      }

      // Body com authUid de outra identidade = tentativa de agir por terceiro: 403, não silêncio.
      if (req.body?.authUid !== undefined && req.body.authUid !== authUid) {
        res.status(403).json({ success: false, error: 'authUid does not match authenticated user' });
        return;
      }

      if (!email) {
        res.status(400).json({
          success: false,
          error: 'Authenticated token has no email',
        });
        return;
      }

      // D731: o claim `country` sai da ficha lida do banco (`workers.country`), nunca do corpo.
      const principal: AccountTyped = { accountType: tokenUser?.accountType, roles: tokenUser?.roles };

      // Check if worker already exists — if so, return existing record
      const existingResult = await this.getProgressUseCase.execute(authUid);
      // FR-88/C-43: ficha existente e telefone no corpo → o init aplica o ramo do telefone (grava, ou PHONE_LOCKED).
      const phoneBranch = !existingResult.isFailure && Boolean(phone);
      if (!existingResult.isFailure && !phoneBranch) {
        // Aceite da política (`lgpdOptIn`, init pelo app): grava no dono do consentimento antes de responder 200.
        if (lgpdOptIn === true) {
          const consent = await this.initWorkerUseCase.recordConsent(existingResult.getValue().id);
          if (consent.isFailure) {
            res.status(400).json({ success: false, error: consent.error });
            return;
          }
        }
        await this.provisionCountryClaim.execute({ uid: authUid, principal, country: existingResult.getValue().country });
        res.status(200).json({
          success: true,
          data: {
            status: 'ok',
            worker: existingResult.getValue(),
          },
        });
        return;
      }

      const result = await this.initWorkerUseCase.execute({
        authUid,
        email,
        emailVerified,
        phone: phone || undefined,
        whatsappPhone: whatsappPhone || undefined,
        lgpdOptIn: lgpdOptIn === true,
        // D733: a região do navegador/aparelho só vale na criação, mapeada a AR|BR (resto → AR).
        country: accountCountryOf(country),
        // D734: o init pelo app (token de serviço da mobile-bff-sa, `appChannel`) nunca cria ficha.
        allowCreate: profileEditChannelOf(res) !== APP_CHANNEL,
      });

      if (result.isFailure) {
        res.status(400).json({
          success: false,
          error: result.error,
        });
        return;
      }

      const output = result.getValue();

      if (output.status === 'not_registered') {
        // `code` é o que o BFF traduz (wf-error-mapper.ts, C-30); o texto não sai de lá.
        res.status(404).json({ success: false, error: 'Worker not registered', code: 'WORKER_NOT_REGISTERED' });
        return;
      }

      // claim_available (login do app): nada foi enviado nem religado. Sem markOtpStarted (não gasta a cota) e SEM
      // provisionCountryClaim: a conta ainda não é dona da ficha, então não ganha o claim de país.
      if (output.status === 'claim_available') {
        res.status(200).json({ success: true, data: {
          status: 'claim_available', code: output.code, phoneHint: output.phoneHint, consentRequired: output.consentRequired,
          ...(output.handoffUrl ? { handoffUrl: output.handoffUrl } : {}),
        } });
        return;
      }

      // claim_pending: OTP foi disparado via Twilio Verify;
      // o frontend deve mostrar o ecrã de confirmação OTP antes de prosseguir.
      if (output.status === 'claim_pending') {
        markOtpStarted(res); // conta na cota de OTP do init (rate limit da rota)
        res.status(200).json({
          success: true,
          data: {
            status: 'claim_pending',
            candidateWorkerId: output.candidateWorkerId,
            phoneMasked: output.phoneMasked,
            verificationSid: output.verificationSid,
            // D797: o app confirma por `phone/confirm` com este id (o mesmo do `verificationSid`; nunca o telefone inteiro).
            challengeId: output.verificationSid,
            code: 'CLAIM_PENDING',
          },
        });
        return;
      }

      if (output.status === 'phone_rejected') {
        // Só o `code` sai (o app o mapeia para tela); nada do banco nem o telefone entra na resposta.
        const httpStatus = output.code === 'PHONE_IN_USE' ? 409 : 422;
        res.status(httpStatus).json({ success: false, error: 'Phone rejected', code: output.code });
        return;
      }

      await this.provisionCountryClaim.execute({ uid: authUid, principal, country: output.worker.country });
      if (output.code) {
        res.status(200).json({ success: true, data: { status: 'ok', code: output.code, worker: output.worker } });
        return;
      }
      res.status(201).json({
        success: true,
        data: {
          status: 'ok',
          worker: output.worker,
        },
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }

  async saveStep(req: Request, res: Response): Promise<void> {
    try {
      // IDOR: o dono vem do TOKEN; `workerId` do corpo é IGNORADO.
      const { step, data } = req.body;

      const authUid = selfUid(req);
      if (!authUid) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      // `data` ausente já derrubava em 500 (TypeError em data.responses); agora é 400.
      if (!step || data == null || typeof data !== 'object') {
        res.status(400).json({
          success: false,
          error: 'Missing required fields: step, data',
        });
        return;
      }

      const workerId = await this.resolveWorkerIdFromAuth(authUid);
      if (!workerId) {
        res.status(404).json({ success: false, error: 'Worker not found' });
        return;
      }

      let result;

      switch (step) {
        case 1:
          result = await this.saveQuizUseCase.execute({
            workerId,
            responses: data.responses || [],
          });
          break;

        case 2:
          result = await this.savePersonalInfoUseCase.execute({
            ...data,
            workerId,
          });
          break;

        case 3:
          result = await this.saveServiceAreaUseCase.execute({
            ...data,
            workerId,
          }, { source: 'worker_self', actorUid: selfUid(req) ?? '' });
          break;

        case 4:
          result = await this.saveAvailabilityUseCase.execute({
            workerId,
            availability: data.availability || [],
          }, { source: 'worker_self', actorUid: selfUid(req) ?? '' });
          break;

        default:
          res.status(400).json({
            success: false,
            error: `Invalid step: ${step}. Must be 1-4`,
          });
          return;
      }

      if (result.isFailure) {
        // step 2 (info pessoal) pode retornar PHONE_NOT_AVAILABLE — mapeia para
        // 409 + code; demais erros caem no 400 genérico.
        sendPersonalInfoFailure(res, result.error);
        return;
      }

      res.status(200).json({
        success: true,
        data: step === 1 ? { message: 'Quiz responses saved' } : result.getValue(),
      });
    } catch (error: any) {
      console.error('SaveStep error:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Internal server error',
      });
    }
  }

  async getProgress(req: Request, res: Response): Promise<void> {
    try {
      // Support both header-based (legacy) and body-injected auth UID from middleware
      const authUid = selfUid(req);

      if (!authUid) {
        res.status(401).json({
          success: false,
          error: 'Unauthorized: missing auth UID',
        });
        return;
      }

      const result = await this.getProgressUseCase.executeWithPhoneVerification(authUid);

      if (result.isFailure) {
        res.status(404).json({
          success: false,
          error: result.error,
        });
        return;
      }

      const { worker, phoneVerification } = result.getValue();
      const restored = await reactivateOnActivity(worker.id, worker.status);
      if (restored) worker.status = restored;
      res.status(200).json({
        success: true,
        data: { ...(await withMissingFields(this.pool(), worker)), phoneVerification },
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      });
    }
  }

  private pool(): Pool {
    return DatabaseConnection.getInstance().getPool();
  }

  /** Relê pelo MESMO caminho do `GET /me`. `null` = não deu. */
  private async rereadWorker(authUid: string): Promise<{ id: string } | null> {
    const fresh = await this.getProgressUseCase.execute(authUid);
    return fresh.isFailure ? null : (fresh.getValue() ?? null);
  }

  /**
   * Passa por `findByAuthUid` DE PROPÓSITO: ele segue a corrente de
   * `merged_into_id` (WorkerAuthRepository.ts:68-76); SELECT direto por
   * `auth_uid` devolveria o CASCO absorvido e a escrita iria para o registro
   * morto. Custo (9 KMS por blur) é dívida medida, na fila da frente.
   */
  private async resolveWorkerIdFromAuth(authUid: string): Promise<string | null> {
    const worker = await this.rereadWorker(authUid);
    return worker?.id ?? null;
  }

  async saveGeneralInfo(req: Request, res: Response): Promise<void> {
    try {
      const authUid = selfUid(req);
      if (!authUid) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      const workerId = await this.resolveWorkerIdFromAuth(authUid);
      if (!workerId) {
        res.status(404).json({ success: false, error: 'Worker not found' });
        return;
      }

      const result = await this.savePersonalInfoUseCase.execute({ ...req.body, workerId }, profileEditChannelOf(res));

      if (result.isFailure) {
        sendPersonalInfoFailure(res, result.error);
        return;
      }

      // ESCRITA CONFIRMADA (D302) — ver WorkerControllerV2Helpers.
      const data = await readFreshProgress(this.pool(), () => this.rereadWorker(authUid), authUid);
      res.status(200).json({ success: true, data });
    } catch (error: any) {
      console.error('SaveGeneralInfo error:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  }

  async saveServiceArea(req: Request, res: Response): Promise<void> {
    try {
      const authUid = selfUid(req);
      if (!authUid) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      const workerId = await this.resolveWorkerIdFromAuth(authUid);
      if (!workerId) {
        res.status(404).json({ success: false, error: 'Worker not found' });
        return;
      }

      const result = await this.saveServiceAreaUseCase.execute({ ...req.body, workerId }, { source: 'worker_self', actorUid: authUid, channel: profileEditChannelOf(res) });

      if (result.isFailure) {
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      res.status(200).json({ success: true, data: { message: 'Service area saved' } });
    } catch (error: any) {
      logger.error(safeErrorFields(error), 'SaveServiceArea error');
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  }

  async getAvailability(req: Request, res: Response): Promise<void> {
    try {
      const authUid = selfUid(req);
      if (!authUid) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      const workerId = await this.resolveWorkerIdFromAuth(authUid);
      if (!workerId) {
        res.status(404).json({ success: false, error: 'Worker not found' });
        return;
      }

      const result = await this.getAvailabilityUseCase.execute(workerId);

      if (result.isFailure) {
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      res.status(200).json({ success: true, data: result.getValue() });
    } catch (error: any) {
      console.error('GetAvailability error:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  }

  async saveAvailability(req: Request, res: Response): Promise<void> {
    try {
      const authUid = selfUid(req);
      if (!authUid) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      const workerId = await this.resolveWorkerIdFromAuth(authUid);
      if (!workerId) {
        res.status(404).json({ success: false, error: 'Worker not found' });
        return;
      }

      const result = await this.saveAvailabilityUseCase.execute({
        workerId,
        availability: req.body.availability || [],
      }, { source: 'worker_self', actorUid: authUid, channel: profileEditChannelOf(res) });

      if (result.isFailure) {
        // Sem isto o 400 é invisível nos logs — foi o que escondeu por semanas
        // o save de disponibilidade falhando em série (03/08: 142 falhas/dia).
        console.warn(`[WorkerControllerV2.saveAvailability] rejected | workerId: ${workerId} | reason: ${result.error}`);
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      res.status(200).json({ success: true, data: { message: 'Availability saved' } });
    } catch (error: any) {
      console.error('SaveAvailability error:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  }

  async lookupByEmail(req: Request, res: Response): Promise<void> {
    try {
      const rawEmail = req.query.email;

      if (!rawEmail || typeof rawEmail !== 'string') {
        res.status(400).json({ success: false, error: 'Missing required query parameter: email' });
        return;
      }

      const email = rawEmail.trim().toLowerCase();

      if (!email.includes('@') || !email.includes('.')) {
        res.status(400).json({ success: false, error: 'Invalid email format' });
        return;
      }

      const result = await this.lookupWorkerByEmailUseCase.execute(email);
      res.status(200).json(result);
    } catch (error: any) {
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
}
