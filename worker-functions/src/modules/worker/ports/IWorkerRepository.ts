import { Worker, WorkerStatus, CreateWorkerDTO, UpdateWorkerStepDTO, SavePersonalInfoDTO } from '../domain/Worker';
import type { WorkerStatusDeclaration } from '../domain/WorkerStatusFlow';
import type { PoolClient } from 'pg';
import type { ActorContext } from '@shared/audit/actorSource';
import { Result } from '@shared/utils/Result';

export interface IWorkerRepository {
  create(data: CreateWorkerDTO): Promise<Result<Worker>>;
  findById(id: string): Promise<Result<Worker | null>>;
  findByAuthUid(authUid: string): Promise<Result<Worker | null>>;
  findByEmail(email: string): Promise<Result<Worker | null>>;
  findByPhone(phone: string): Promise<Result<Worker | null>>;
  findByPhoneCandidates(candidates: string[]): Promise<Result<Worker | null>>;
  updatePersonalInfo(data: Omit<SavePersonalInfoDTO, 'termsAccepted' | 'privacyAccepted'> & {
    termsAccepted: boolean;
    privacyAccepted: boolean;
  }): Promise<Result<Worker>>;
  /** Zera a foto de perfil (única escrita que apaga; o PATCH nunca apaga). Idempotente. */
  clearProfilePhoto(workerId: string): Promise<Result<void>>;
  updateAuthUid(workerId: string, authUid: string, phone?: string, consentAt?: Date): Promise<Result<Worker>>;
  /** Aceite da política na ficha existente: COALESCE do trio de consentimento (o 1º aceite vale). `false` = ficha não achada. */
  recordConsentIfMissing(workerId: string, consentAt: Date): Promise<boolean>;
  /**
   * Grava o telefone SÓ se a ficha ainda não tem (NULL ou vazio). Devolve a ficha, ou `null` se já havia telefone.
   * NÃO captura erro do banco: o `23505` de `idx_workers_phone_unique` sobe para o caso de uso decidir.
   */
  setPhoneIfNull(workerId: string, phone: string): Promise<Worker | null>;
  updateImportedWorkerData(
    workerId: string,
    data: { authUid: string; email: string; consentAt?: Date },
    /** Roda na mesma transação do UPDATE (falhou = a ligação da conta desfaz). Com ele a escrita passa por `withActorContext`. */
    afterUpdate?: (tx: PoolClient) => Promise<void>,
  ): Promise<Result<Worker>>;
  updateStatus(workerId: string, status: WorkerStatus, declaration: WorkerStatusDeclaration): Promise<void>;
  /** Retorna o novo status se houve mudança, ou null se inalterado / DISABLED. */
  recalculateStatus(workerId: string, declaration: WorkerStatusDeclaration): Promise<WorkerStatus | null>;
  delete(workerId: string): Promise<Result<void>>;
  deleteByAuthUid(authUid: string): Promise<Result<void>>;
  /**
   * Marca/desmarca worker como conta de teste; marcar grava também a dispensa de celular verificado.
   * Retorna o flag resultante e se a dispensa foi gravada AGORA, ou null se não existir.
   */
  updateTestFlag(
    workerId: string,
    isTest: boolean,
    actor?: ActorContext | null,
  ): Promise<{ isTest: boolean; waiverGranted: boolean } | null>;
  /**
   * Ids de todos os workers ABSORVIDOS (mesmo `country`, cadeia até 10 saltos)
   * cuja corrente `merged_into_id` termina em `survivorId`. Ver
   * `@shared/database/findAbsorbedWorkerIds` — usado para o sobrevivente
   * abrir/apagar documento cujo caminho no GCS ainda carrega o id absorvido.
   */
  findAbsorbedWorkerIds(survivorId: string): Promise<string[]>;
  /**
   * Existe ficha com `merged_into_id = workerId` cujo `auth_uid` é REAL (não sintético)?
   * Usado por `isClaimableWorker` (claim): a sobrevivente que absorveu um login real não é reclamável.
   */
  hasAbsorbedRealLogin(workerId: string): Promise<Result<boolean>>;
}
