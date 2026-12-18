import { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import type { ActorContext } from '@shared/audit/actorSource';
import {
  assertWorkerCanApply,
  WorkerNotEligibleError,
  isBlockedAttemptReason,
  type WorkerEligibilityReason,
} from '../domain/WorkerApplicationEligibility';
import { RecordBlockedAttemptUseCase } from './RecordBlockedAttemptUseCase';
import { CreateManualWjaWithEncuadreUseCase } from './CreateManualWjaWithEncuadreUseCase';
import { vacancyPrescreeningUrl } from '@shared/utils/vacancyUrls';
import { enqueueDomainEvent } from '@shared/events/enqueueDomainEvent';
import { APPLICATION_CREATED_EVENT, type ApplicationCreatedPayload } from '@modules/regua/domain/types';
import { readVacancyApplicability, toApplyApplicability } from '../infrastructure/vacancyApplicabilityReader';

export interface ApplyToVacancyParams {
  workerId: string;
  jobPostingId: string;
  /** Canal de aquisição (facebook, luz_whatsapp, etc.) ou null quando ausente. */
  acquisitionChannel: string | null;
  /** Nome decriptado do worker (auditoria worker_raw_name do encuadre). */
  workerName?: string;
  /** Telefone do worker (auditoria worker_raw_phone do encuadre). */
  workerPhone?: string;
  /**
   * Quem está postulando. Omitido, usa o ator da request (ALS) — que no app é o
   * próprio prestador. A capability da Luz passa `luzActor('apply')`, senão a
   * postulação feita na conversa não teria ator (chamada MCP não tem sessão de
   * painel) e cairia em `nao_instrumentado`.
   */
  actor?: ActorContext;
}

export type ApplyToVacancyResult =
  | {
      ok: true;
      wjaId: string | null;
      /**
       * Spec 067 FR-16 / spec 120: a URL do pré-screening da casa, devolvida SÓ na postulação aprovada. Deixou de sair das rotas
       * públicas (`/api/public/v1/jobs`, `/api/vacancies/:id`).
       */
      prescreeningUrl: string;
    }
  | {
      ok: false;
      code: 'WORKER_NOT_ELIGIBLE';
      httpStatus: number;
      reason: WorkerEligibilityReason;
      workerStatus: string | null;
      missingFields: string[];
    }
  | {
      /** Spec 084 (P4/R6): vaga dada de baja não recebe candidatura (app e Luz/MCP) — só consulta. */
      ok: false;
      code: 'VACANCY_DE_BAJA';
      httpStatus: 409;
      reason: 'vacancy_de_baja';
      workerStatus: null;
      missingFields: string[];
    }
  | {
      /** semaforo-da-vaga F4 (I4): vaga que o dono de publicável não publica (paciente pausado, serviço inativo, rascunho...) não recebe candidatura. */
      ok: false;
      code: 'VACANCY_NOT_PUBLISHABLE';
      httpStatus: 409;
      reason: 'vacancy_not_publishable';
      workerStatus: null;
      missingFields: string[];
    };

/**
 * ApplyToVacancyUseCase — postulação de um worker numa vaga, com as MESMAS
 * regras do endpoint do app (fonte única de elegibilidade).
 *
 * Extraído de WorkerApplicationsController.trackChannel (linhas 104-141 antes
 * da extração): compõe assertWorkerCanApply + RecordBlockedAttemptUseCase +
 * CreateManualWjaWithEncuadreUseCase. O controller delega; a capability MCP
 * da Luz (worker.application.register) chamará o mesmo use case.
 *
 * Erros de infraestrutura (banco fora etc.) PROPAGAM — só a inelegibilidade
 * vira {ok:false} semântico.
 */
export class ApplyToVacancyUseCase {
  constructor(
    private readonly recordBlockedAttemptUseCase: RecordBlockedAttemptUseCase = new RecordBlockedAttemptUseCase(),
    private readonly createManualWjaWithEncuadreUseCase: CreateManualWjaWithEncuadreUseCase = new CreateManualWjaWithEncuadreUseCase(),
  ) {}

  async execute(db: Pool, params: ApplyToVacancyParams): Promise<ApplyToVacancyResult> {
    const { workerId, jobPostingId, acquisitionChannel, workerName, workerPhone, actor } = params;

    try {
      await assertWorkerCanApply(db, workerId);
    } catch (err) {
      if (err instanceof WorkerNotEligibleError && isBlockedAttemptReason(err.reason)) {
        // Instrumenta a tentativa bloqueada. Awaited de propósito: em Cloud Run,
        // trabalho em background após o response é estrangulado/descartado, o que
        // perderia a gravação. A conexão já está quente (assertWorkerCanApply acima)
        // e o upsert é single-row indexado (latência sub-ms). O use case é à prova de
        // falha (try/catch interno, nunca lança), então o caller nunca é bloqueado por erro.
        const missingFields = await this.recordBlockedAttemptUseCase.execute({
          workerId,
          jobPostingId,
          reason: err.reason,
          acquisitionChannel,
        });
        return {
          ok: false,
          code: err.code,
          httpStatus: err.status,
          reason: err.reason,
          workerStatus: err.workerStatus,
          missingFields,
        };
      }
      throw err;
    }

    // Spec 084 (P4/R6/F10) + semaforo-da-vaga F4 (I4): candidata-se SÓ a vaga que o dono de publicável publica (com `incluirTeste`),
    // a mesma regra da página pública — não há regra própria aqui. Baixada mantém o código da 084; as demais, `VACANCY_NOT_PUBLISHABLE`.
    const applicability = toApplyApplicability(await readVacancyApplicability(db, jobPostingId));
    if (applicability === 'DE_BAJA') {
      return { ok: false, code: 'VACANCY_DE_BAJA', httpStatus: 409, reason: 'vacancy_de_baja', workerStatus: null, missingFields: [] };
    }
    if (applicability === 'NOT_PUBLISHABLE') {
      return { ok: false, code: 'VACANCY_NOT_PUBLISHABLE', httpStatus: 409, reason: 'vacancy_not_publishable', workerStatus: null, missingFields: [] };
    }

    // Transação com carimbo de ator: o trigger de histórico grava quem postulou
    // (a Luz na conversa × o próprio prestador no app) — ver actorContext.
    const { wjaId } = await withActorContext(
      db,
      async (client) => {
        const created = await this.createManualWjaWithEncuadreUseCase.execute(client, {
          workerId,
          jobPostingId,
          acquisitionChannel,
          workerName,
          workerPhone,
        });
        // Spec 123 (DF-17): a postulação fecha a Régua 01 e abre a 02/03. Na mesma transação: sem candidatura, sem evento.
        if (created.wjaId) {
          const payload: ApplicationCreatedPayload = { applicationId: created.wjaId, workerId, vacancyId: jobPostingId, source: 'portal' };
          await enqueueDomainEvent(client, { event: APPLICATION_CREATED_EVENT, payload });
        }
        return created;
      },
      actor,
    );

    // Spec 120: o pré-screening é da casa (URL derivada da vaga), não mais o link Talentum; só no ramo APROVADO.
    return { ok: true, wjaId, prescreeningUrl: vacancyPrescreeningUrl(jobPostingId) };
  }
}
