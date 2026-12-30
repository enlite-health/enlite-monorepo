import { Result } from '@shared/utils/Result';
import { logger } from '@shared/logging';
import { resourceIdHash } from '@shared/audit/resourceAccessLog';
import { IMPORT_EMAIL_SUFFIX, SYNTHETIC_AUTH_UID_PREFIXES } from '../../../infrastructure/services/WorkerPhoneMergeTypes';
import type { IWorkerRepository } from '../ports/IWorkerRepository';

/**
 * Ficha IMPORTADA (auth_uid sintético reclamável). Definição ÚNICA (D514): usada pelo claim
 * (busca e confirm) e pelo InitWorkerUseCase.
 *
 * Reaproveita a lista de sintéticos (SSOT: WorkerPhoneMergeTypes). `talentum_` é sintético mas NÃO
 * é reclamável (de propósito: ver syntheticPrefixesParity.test.ts), por isso sai daqui.
 */
export const IMPORT_PREFIXES: readonly string[] = [
  ...SYNTHETIC_AUTH_UID_PREFIXES.filter((p) => p !== 'talentum_'),
  // Case-file import. Its generator was removed in 04/2026 and the prefix left the lists with it, but the records stayed
  // in the database, unclaimable (incident 2026-12-30). Kept out of SYNTHETIC_AUTH_UID_PREFIXES on purpose: that list is
  // frozen in migration 580 (syntheticPrefixesParity.test.ts) and changing it is a database change.
  'caseimport_',
];

/**
 * Every auth_uid prefix that is NOT a real login. Read by isSyntheticHolder and by hasAbsorbedRealLogin: an import that
 * absorbed a `caseimport_` record absorbed no real login and stays claimable.
 */
export const NOT_REAL_LOGIN_PREFIXES: readonly string[] = [...new Set([...SYNTHETIC_AUTH_UID_PREFIXES, ...IMPORT_PREFIXES])];

export function isImportedWorker(authUid: string | null | undefined): boolean {
  if (!authUid) return false;
  return IMPORT_PREFIXES.some((prefix) => authUid.startsWith(prefix));
}

/**
 * Pode ser reclamada via OTP: importada E que não absorveu uma ficha de login real.
 * A sobrevivente sintética de um merge que engoliu um login real não é reclamável: reclamá-la
 * entregaria o histórico de outra pessoa a quem só prova o telefone (P5/A, 09/11).
 * Só restringe. Falha de leitura vira Result.fail (nunca "reclamável" por omissão).
 */
export async function isClaimableWorker(
  workerRepository: Pick<IWorkerRepository, 'hasAbsorbedRealLogin'>,
  ficha: { id: string; authUid?: string | null },
): Promise<Result<boolean>> {
  if (!isImportedWorker(ficha.authUid)) return Result.ok(false);
  const absorbed = await workerRepository.hasAbsorbedRealLogin(ficha.id);
  if (absorbed.isFailure) return Result.fail<boolean>(absorbed.error!);
  return Result.ok(!absorbed.getValue());
}

type PhoneHolder = { id: string; authUid?: string | null; email?: string | null };

/**
 * Not a real login: any synthetic auth_uid prefix OR the import e-mail suffix. Deliberately the WIDEST reading, so a
 * record that only one of the two signals marks (an import prefix that is not in the list yet) is never offered to the
 * account-link flow as if it were a real account.
 */
export function isSyntheticHolder(holder: Omit<PhoneHolder, 'id'>): boolean {
  const uid = holder.authUid ?? '';
  return (
    NOT_REAL_LOGIN_PREFIXES.some((p) => uid.startsWith(p)) ||
    (holder.email ?? '').toLowerCase().endsWith(IMPORT_EMAIL_SUFFIX)
  );
}

/** Which flow serves someone who typed a phone that ANOTHER record holds. */
export type PhoneHolderRoute = 'claim' | 'link' | 'team';

/**
 * The ONE owner of that decision (incident 2026-12-30: phone-verification/start and account-link each had its own rule
 * and pointed at each other, so no code was ever sent):
 *   claim → imported and claimable: the OTP goes to the phone on record (phone-verification/start)
 *   link  → real login: account-link merges the two accounts
 *   team  → synthetic but not claimable: neither flow can serve it. Logged as `phone_holder_dead_end` (hash and uid
 *           prefix only) so the dead end is seen without waiting for a support message.
 * `link` is exactly `!isSyntheticHolder`: account-link reads that function, so the two flows cannot disagree.
 */
export async function routePhoneHolder(
  workerRepository: Pick<IWorkerRepository, 'hasAbsorbedRealLogin'>,
  holder: PhoneHolder,
): Promise<Result<PhoneHolderRoute>> {
  const claimable = await isClaimableWorker(workerRepository, holder);
  if (claimable.isFailure) return Result.fail<PhoneHolderRoute>(claimable.error!);
  if (claimable.getValue()) return Result.ok<PhoneHolderRoute>('claim');
  if (!isSyntheticHolder(holder)) return Result.ok<PhoneHolderRoute>('link');
  const uid = holder.authUid ?? '';
  logger.child({ source: 'routePhoneHolder' }).warn({
    msg: 'phone_holder_dead_end',
    holderIdHash: resourceIdHash(holder.id),
    // Up to the first "_" only: the rest of a synthetic uid can be a phone number.
    uidPrefix: uid.includes('_') ? uid.slice(0, uid.indexOf('_') + 1) : 'none',
  });
  return Result.ok<PhoneHolderRoute>('team');
}
