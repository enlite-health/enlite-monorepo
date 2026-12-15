import { prescreeningBadge } from '../prescreeningBadge';

const STAGES = ['INVITED', 'PRE_SCREENING', 'IN_PROGRESS', 'COMPLETED', 'QUALIFIED', 'IN_DOUBT', 'NOT_QUALIFIED', 'SELECTED', 'REJECTED'];
const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-02T10:00:00.000Z';

describe('prescreeningBadge (DF-9) — mesmo texto do CASE WHEN que vivia no SQL', () => {
  describe.each(STAGES)('etapa %s', (stage) => {
    it.each([null, undefined, 'manual', 'system', 'whatsapp'])('origem %s → sem selo', (source) => {
      expect(prescreeningBadge({ source, stage, latestTalentumStatus: null, latestTalentumUpdatedAt: null, serviceReceiptAt: null })).toBeNull();
    });
    it('origem talentum sem linha de pré-screening → a etapa', () => {
      expect(prescreeningBadge({ source: 'talentum', stage, latestTalentumStatus: null, latestTalentumUpdatedAt: null, serviceReceiptAt: null })).toBe(stage);
    });
    it('origem talentum com linha não PENDING → a etapa', () => {
      expect(prescreeningBadge({ source: 'talentum', stage, latestTalentumStatus: 'QUALIFIED', latestTalentumUpdatedAt: T0, serviceReceiptAt: null })).toBe(stage);
    });
    it('origem talentum com linha PENDING e sem recibo → PENDING', () => {
      expect(prescreeningBadge({ source: 'talentum', stage, latestTalentumStatus: 'PENDING', latestTalentumUpdatedAt: T0, serviceReceiptAt: null })).toBe('PENDING');
    });
  });

  it('origem talentum com etapa nula e sem PENDING → null', () => {
    expect(prescreeningBadge({ source: 'talentum', stage: null, latestTalentumStatus: null, latestTalentumUpdatedAt: null, serviceReceiptAt: null })).toBeNull();
  });

  it('PENDING com recibo do serviço MAIS NOVO → sem PENDING (cai na etapa)', () => {
    expect(prescreeningBadge({ source: 'talentum', stage: 'QUALIFIED', latestTalentumStatus: 'PENDING', latestTalentumUpdatedAt: T0, serviceReceiptAt: T1 })).toBe('QUALIFIED');
  });

  it('PENDING com recibo do serviço MAIS ANTIGO → continua PENDING', () => {
    expect(prescreeningBadge({ source: 'talentum', stage: 'QUALIFIED', latestTalentumStatus: 'PENDING', latestTalentumUpdatedAt: T1, serviceReceiptAt: T0 })).toBe('PENDING');
  });

  it('aceita Date vindo do driver pg', () => {
    expect(prescreeningBadge({ source: 'talentum', stage: 'IN_DOUBT', latestTalentumStatus: 'PENDING', latestTalentumUpdatedAt: new Date(T0), serviceReceiptAt: new Date(T1) })).toBe('IN_DOUBT');
  });
});
