import { addDaysToDateString } from '@modules/case/domain/itineraryEvents';
import type { DocumentValidations } from './WorkerDocuments';

// =====================
// WorkerDocExpiry — campos de vencimento (migration 015)
// =====================
export interface WorkerDocExpiry {
  workerId: string;
  criminalRecordExpiry: Date | null;
  insuranceExpiry: Date | null;
  professionalRegExpiry: Date | null;
  // Flags calculadas (da view workers_docs_expiry_alert)
  criminalExpiringSoon?: boolean;
  insuranceExpiringSoon?: boolean;
  profregExpiringSoon?: boolean;
  criminalExpired?: boolean;
  insuranceExpired?: boolean;
  profregExpired?: boolean;
}

export interface UpdateDocExpiryDTO {
  workerId: string;
  criminalRecordExpiry?: Date | null;
  insuranceExpiry?: Date | null;
  professionalRegExpiry?: Date | null;
}

/** As três colunas de vencimento como `YYYY-MM-DD` (texto do banco, sem fuso). */
export interface WorkerDocExpiryDates {
  criminalRecordExpiry: string | null;
  insuranceExpiry: string | null;
  professionalRegExpiry: string | null;
}

export type DocumentExpiryStatus = 'VALID' | 'EXPIRING_SOON' | 'EXPIRED';

export interface DocumentExpiry {
  expiresOn: string;
  status: DocumentExpiryStatus;
}

const EXPIRY_COLUMN_BY_DOC_TYPE = {
  criminal_record: 'criminalRecordExpiry',
  liability_insurance: 'insuranceExpiry',
  professional_registration: 'professionalRegExpiry',
} as const;

export const EXPIRING_SOON_DAYS = 30;

/**
 * Dono do estado de vencimento (spec 133 §1.4). Só entra documento com data E validação do mesmo `docType`:
 * o reenvio apaga a validação mas não a data, e `null` nunca vira `VALID`.
 */
export function documentExpiryOf(
  dates: WorkerDocExpiryDates | null | undefined,
  validations: DocumentValidations | undefined,
  today: string,
): Partial<Record<keyof typeof EXPIRY_COLUMN_BY_DOC_TYPE, DocumentExpiry>> {
  const soonLimit = addDaysToDateString(today, EXPIRING_SOON_DAYS);
  const out: Partial<Record<keyof typeof EXPIRY_COLUMN_BY_DOC_TYPE, DocumentExpiry>> = {};
  for (const docType of Object.keys(EXPIRY_COLUMN_BY_DOC_TYPE) as (keyof typeof EXPIRY_COLUMN_BY_DOC_TYPE)[]) {
    const expiresOn = dates?.[EXPIRY_COLUMN_BY_DOC_TYPE[docType]];
    if (!expiresOn || !validations?.[docType]) continue;
    const status = expiresOn < today ? 'EXPIRED' : expiresOn < soonLimit ? 'EXPIRING_SOON' : 'VALID';
    out[docType] = { expiresOn, status };
  }
  return out;
}
