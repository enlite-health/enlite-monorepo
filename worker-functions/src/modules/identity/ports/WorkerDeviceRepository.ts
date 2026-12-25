import type { PoolClient } from 'pg';
import type { ActiveWorkerDevice, WorkerDeviceStatusView } from '../domain/WorkerDevice';

export interface RegisterDeviceRecord {
  workerId: string;
  installationId: string;
  publicKey: string;
  /** Já CIFRADO (nunca o token em claro); `null` = o app não informou token. */
  fcmTokenEnc: string | null;
}

export interface RevokedDeviceView {
  deviceId: string;
  /** Ciphertext do token (decifrado só na hora do push); `null` = sem token. */
  fcmTokenEnc: string | null;
}

export interface RegisteredDevice {
  deviceId: string;
  /** Linha que este registro revogou (inclusive a do MESMO aparelho re-registrando); `null` = não havia ativo. */
  replacedDeviceId: string | null;
  /**
   * `true` só se este registro desligou o ativo de OUTRA instalação da mesma cuidadora (celular novo, D795).
   * `false` = não havia ativo, ou é o mesmo aparelho re-registrando. Vem do UPDATE da própria transação.
   */
  replacedPrevious: boolean;
}

/** Porta de persistência de `worker_devices`. A regra "um ativo por cuidadora" mora no banco; aqui só se a usa. */
export interface WorkerDeviceRepository {
  /** UMA transação: revoga o ativo anterior (motivo `substituido`) e insere o novo ativo. */
  registerReplacingActive(record: RegisterDeviceRecord): Promise<RegisteredDevice>;
  findActive(workerId: string): Promise<ActiveWorkerDevice | null>;
  /** Marca o ativo como revogado por operador. `null` = não havia aparelho ativo. */
  revokeActive(workerId: string, operatorUid: string): Promise<RevokedDeviceView | null>;
  /** Grava `wiped_at` uma só vez. `false` = aparelho desconhecido ou já confirmado. */
  confirmWipe(workerId: string, installationId: string): Promise<boolean>;
  /** Painel: há aparelho ativo? e a última revogação por operador (quando, `wiped_at`, NOME de quem pediu — nunca o uid). */
  findStatus(workerId: string): Promise<WorkerDeviceStatusView>;
  /** `workers.auth_uid` (uid do Firebase) da cuidadora; `null` = ficha inexistente. */
  findAuthUid(workerId: string): Promise<string | null>;
}

/** Who gets a chat push (spec 134). Kept apart from the repository port: only the push request reads it. */
export interface ChatPushRecipients {
  /** Worker files of the person (merged people included) that have an active device with a token. */
  findWorkersWithPushOf(personId: string): Promise<string[]>;
  personExists(personId: string): Promise<boolean>;
}

/** What the account join does to devices, always inside the caller's transaction. */
export interface WorkerDeviceJoin {
  /** Account join, in the caller's transaction: leaves one active device across both workers. Returns how many it revoked. */
  revokeExtraOnJoin(tx: PoolClient, join: DeviceJoin): Promise<number>;
  /** Join undo, in the caller's transaction: reactivates only what that join revoked and nothing touched since. */
  restoreAfterJoinUndo(tx: PoolClient, undo: DeviceJoinUndo): Promise<{ reactivated: number; keptRevoked: number }>;
}

/** A phone that may still hand over what it has pending before wiping itself. */
export interface ReplacedDeviceDirectory {
  findReplaced(workerId: string, installationId: string): Promise<{ publicKey: string; revokedAt: Date } | null>;
}

export interface DeviceJoin {
  survivorId: string;
  absorbedId: string;
  /** The survivor's session is making the request: its device is the one in use. */
  survivorIsRequester: boolean;
}

export interface DeviceJoinUndo {
  survivorId: string;
  absorbedId: string;
  mergeAuditId: number | bigint;
}

/** Revogação de sessão do Firebase (molde: `areasClaim.ts`). */
export interface SessionRevoker {
  revokeRefreshTokens(uid: string): Promise<void>;
}

/** Cifra do token FCM (KMS). Nunca devolve nem registra o token em claro fora do envio. */
export interface TokenCipher {
  encrypt(plain: string): Promise<string | null>;
  decrypt(cipher: string): Promise<string>;
}
