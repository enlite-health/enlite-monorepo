/**
 * documentExpiryOf — spec 133 B1-T5: vencimento por documento, só para quem tem data E validação. Dados sintéticos.
 */
import { documentExpiryOf, type WorkerDocExpiryDates } from '../WorkerDocExpiry';
import type { DocumentValidations } from '../WorkerDocuments';

const TODAY = '2026-12-10';
const OK = { validatedBy: 'admin@example.test', validatedAt: '2026-01-01T00:00:00.000Z' };
const NONE: WorkerDocExpiryDates = { criminalRecordExpiry: null, insuranceExpiry: null, professionalRegExpiry: null };
const VALIDATED: DocumentValidations = { criminal_record: OK, liability_insurance: OK, professional_registration: OK };

describe('documentExpiryOf', () => {
  it.each([
    ['2026-12-09', 'EXPIRED'],
    ['2026-12-10', 'EXPIRING_SOON'],
    ['2027-01-08', 'EXPIRING_SOON'], // hoje + 29
    ['2027-01-09', 'VALID'], // hoje + 30
  ])('%s → %s', (expiresOn, status) => {
    expect(documentExpiryOf({ ...NONE, criminalRecordExpiry: expiresOn }, VALIDATED, TODAY)).toEqual({
      criminal_record: { expiresOn, status },
    });
  });

  it('cada coluna vai para o seu docType', () => {
    const dates = { criminalRecordExpiry: '2027-03-01', insuranceExpiry: '2027-04-01', professionalRegExpiry: '2027-05-01' };
    expect(documentExpiryOf(dates, VALIDATED, TODAY)).toEqual({
      criminal_record: { expiresOn: '2027-03-01', status: 'VALID' },
      liability_insurance: { expiresOn: '2027-04-01', status: 'VALID' },
      professional_registration: { expiresOn: '2027-05-01', status: 'VALID' },
    });
  });

  it('data sem validação do MESMO docType fica fora', () => {
    const dates = { ...NONE, insuranceExpiry: '2027-04-01' };
    expect(documentExpiryOf(dates, { criminal_record: OK }, TODAY)).toEqual({});
  });

  it('data nula fica fora; sem linha de datas = {}', () => {
    expect(documentExpiryOf(NONE, VALIDATED, TODAY)).toEqual({});
    expect(documentExpiryOf(null, VALIDATED, TODAY)).toEqual({});
  });
});
