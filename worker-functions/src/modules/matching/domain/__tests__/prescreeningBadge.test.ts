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

  // Spec 120 (paridade): no fluxo do serviço, entre o COMPLETED e o veredito, o card mostrava "Completado"; com a Talentum era
  // "Analizando..." (PENDING). A sessão mais recente do serviço concluída e sem veredito = PENDING, como a Talentum.
  describe('sessão do serviço concluída', () => {
    const base = { source: 'talentum', stage: 'COMPLETED', latestTalentumStatus: 'COMPLETED', latestTalentumUpdatedAt: T0, serviceReceiptAt: T1 };
    it('sem veredito ainda → PENDING', () => {
      expect(prescreeningBadge({ ...base, serviceSessionCompleted: true, serviceSessionVerdict: null })).toBe('PENDING');
    });
    it.each(['QUALIFIED', 'IN_DOUBT', 'NOT_QUALIFIED'])('com veredito %s → a etapa', (verdict) => {
      expect(prescreeningBadge({ ...base, serviceSessionCompleted: true, serviceSessionVerdict: verdict })).toBe('COMPLETED');
    });
    it('sessão não concluída → a etapa (IN_PROGRESS não vira PENDING)', () => {
      expect(prescreeningBadge({ ...base, stage: 'IN_PROGRESS', serviceSessionCompleted: false, serviceSessionVerdict: null })).toBe('IN_PROGRESS');
    });
    it('origem não talentum continua sem selo', () => {
      expect(prescreeningBadge({ ...base, source: 'manual', serviceSessionCompleted: true, serviceSessionVerdict: null })).toBeNull();
    });
  });

  it('aceita Date vindo do driver pg', () => {
    expect(prescreeningBadge({ source: 'talentum', stage: 'IN_DOUBT', latestTalentumStatus: 'PENDING', latestTalentumUpdatedAt: new Date(T0), serviceReceiptAt: new Date(T1) })).toBe('IN_DOUBT');
  });
});
