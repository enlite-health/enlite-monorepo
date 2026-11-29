import {
  DailyReportTemplate, omItemKey, sameReportContent, type OmOption, type OmOptionsByItem, type ReportAnswer, type ReportContent, type Scale, type ScaleCatalog,
} from '../DailyReport';

/** OM (escala de múltipla escolha) do informe da guarda — F4B, DC-8/DC-9. Texto 100% sintético ("Señal de prueba"). */
const CATALOG: ScaleCatalog = new Map<string, Scale>([
  ['OM', { code: 'OM', name: 'OM', answeredBy: 'AT', answerKind: 'MULTI_CHOICE', options: [], reasons: [] }],
  ['SN', { code: 'SN', name: 'SN', answeredBy: 'AT', answerKind: 'SINGLE_CHOICE', options: [{ code: 'si', position: 1, label: 'si', meaning: 'si', score: null, alert: null, asksReason: false }], reasons: [] }],
]);
const opt = (id: string, position: number): OmOption => ({ id, position, label: `Señal de prueba ${id}` });
const LISTA_DO_ITEM: readonly OmOption[] = [opt('p2', 2), opt('p1', 1), opt('p3', 3)];
const withList = (...pairs: Array<[string, readonly OmOption[]]>): OmOptionsByItem => new Map(pairs);

const objOm = { id: 'o-om', title: 't', question: '¿hay señales?', scaleCode: 'OM' };
const objSn = { id: 'o-sn', title: 't', question: '¿lo hizo?', scaleCode: 'SN' };
const actOm = { id: 'a-om', title: 't', description: null, scaleCode: 'OM', frequency: null };

const molde = () => DailyReportTemplate.build('v1', [objOm, objSn], [actOm], CATALOG, withList([omItemKey('objective', 'o-om'), LISTA_DO_ITEM], [omItemKey('activity', 'a-om'), [opt('q1', 1)]]));
const sn: ReportAnswer = { itemKind: 'objective', itemId: 'o-sn', scaleCode: 'SN', answer: { kind: 'choice', optionCode: 'si', reasonCode: null } };
const om = (optionCode: 'NINGUNA' | 'LISTA', pickIds: string[], over: Partial<ReportAnswer> = {}): ReportAnswer =>
  ({ itemKind: 'objective', itemId: 'o-om', scaleCode: 'OM', answer: { kind: 'multi', optionCode, pickIds }, ...over });
const erro = (answers: ReportAnswer[]): string | null => {
  try {
    molde().validate(answers, CATALOG);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
};

describe('molde — item OM só entra com a lista do item (DC-9)', () => {
  it('item OM SEM opção não é perguntado (nem objetivo nem atividade); o de botões segue', () => {
    const t = DailyReportTemplate.build('v1', [objOm, objSn], [actOm], CATALOG);
    expect(t.objectives.map((o) => o.id)).toEqual(['o-sn']);
    expect(t.activities).toEqual([]);
  });
  it('item OM COM lista entra, com `options` ordenadas por position; item de botões nunca carrega `options`', () => {
    const t = molde();
    expect(t.objectives.map((o) => o.id)).toEqual(['o-om', 'o-sn']);
    expect(t.objectives[0].options?.map((o) => o.id)).toEqual(['p1', 'p2', 'p3']);
    expect(t.activities[0].options?.map((o) => o.id)).toEqual(['q1']);
    expect('options' in t.objectives[1]).toBe(false);
  });
  it('lista de OUTRO item não vale: o item sem a sua própria lista continua de fora', () => {
    const t = DailyReportTemplate.build('v1', [objOm], [], CATALOG, withList([omItemKey('activity', 'o-om'), LISTA_DO_ITEM]));
    expect(t.objectives).toEqual([]);
  });
});

describe('validate — resposta OM (NINGUNA | LISTA + picks)', () => {
  it('NINGUNA sem pick é aceita; LISTA com 1 e com várias picks da lista do item é aceita (controle positivo)', () => {
    expect(erro([sn, om('NINGUNA', [])])).toBeNull();
    expect(erro([sn, om('LISTA', ['p1'])])).toBeNull();
    expect(erro([sn, om('LISTA', ['p3', 'p1'])])).toBeNull();
  });
  it('LISTA sem pick → om_selection_invalid', () => {
    expect(erro([sn, om('LISTA', [])])).toBe('om_selection_invalid');
  });
  it('NINGUNA com pick → om_selection_invalid', () => {
    expect(erro([sn, om('NINGUNA', ['p1'])])).toBe('om_selection_invalid');
  });
  it('pick repetida → om_selection_invalid; mais de 20 picks → om_selection_invalid', () => {
    expect(erro([sn, om('LISTA', ['p1', 'p1'])])).toBe('om_selection_invalid');
    expect(erro([sn, om('LISTA', Array.from({ length: 21 }, (_, i) => `x${i}`))])).toBe('om_selection_invalid');
  });
  it('pick que não é da lista do item (inclusive a de OUTRO item) → om_option_unknown', () => {
    expect(erro([sn, om('LISTA', ['p-que-nao-existe'])])).toBe('om_option_unknown');
    expect(erro([sn, om('LISTA', ['p1', 'q1'])])).toBe('om_option_unknown');
    expect(erro([sn, om('LISTA', ['q1'])])).toBe('om_option_unknown');
  });
  it('opção-pai desconhecida → option_unknown; resposta OM numa escala de botões → scale_mismatch; botões numa escala OM → scale_mismatch', () => {
    expect(erro([sn, { ...om('LISTA', ['p1']), answer: { kind: 'multi', optionCode: 'XYZ' as never, pickIds: [] } }])).toBe('option_unknown');
    expect(erro([{ ...om('LISTA', ['p1']), itemId: 'o-sn', scaleCode: 'SN' }, om('NINGUNA', [])])).toBe('scale_mismatch');
    expect(erro([sn, { ...om('NINGUNA', []), answer: { kind: 'choice', optionCode: 'NINGUNA', reasonCode: null } }])).toBe('scale_mismatch');
  });
  it('resposta OM de item que NÃO está no molde (sem lista) → item_not_in_pti', () => {
    const semLista = DailyReportTemplate.build('v1', [objOm, objSn], [], CATALOG);
    expect(() => semLista.validate([sn, om('NINGUNA', [])], CATALOG)).toThrow('item_not_in_pti');
  });
  it('o erro é só o código: nenhuma pick nem rótulo na mensagem', () => {
    const e = erro([sn, om('LISTA', ['id-secreto-123'])]);
    expect(e).toBe('om_option_unknown');
    expect(e).not.toMatch(/id-secreto|Señal/);
  });
});

describe('sameReportContent — OM (idempotência do replay)', () => {
  const base: ReportContent = {
    workerId: 'w', slotId: 's', onDate: '2026-11-16', ptiVersionId: 'v1', narrative: 'n', narrativeSource: 'TYPED',
    deviceSubmittedAt: new Date('2026-11-17T12:00:00.000Z'), appVersion: '1', answers: [],
  };
  const com = (a: ReportAnswer): ReportContent => ({ ...base, answers: [a] });
  it('ignora a ORDEM das picks e a ordem das respostas', () => {
    expect(sameReportContent(com(om('LISTA', ['p1', 'p2'])), com(om('LISTA', ['p2', 'p1'])))).toBe(true);
    expect(sameReportContent({ ...base, answers: [sn, om('LISTA', ['p1', 'p2'])] }, { ...base, answers: [om('LISTA', ['p2', 'p1']), sn] })).toBe(true);
  });
  it('distingue conteúdo: outra pick, subconjunto, NINGUNA × LISTA', () => {
    expect(sameReportContent(com(om('LISTA', ['p1', 'p2'])), com(om('LISTA', ['p1', 'p3'])))).toBe(false);
    expect(sameReportContent(com(om('LISTA', ['p1', 'p2'])), com(om('LISTA', ['p1'])))).toBe(false);
    expect(sameReportContent(com(om('NINGUNA', [])), com(om('LISTA', ['p1'])))).toBe(false);
  });
  it('OM e botões com o mesmo código de opção são chaves distintas', () => {
    const botao: ReportAnswer = { ...om('NINGUNA', []), answer: { kind: 'choice', optionCode: 'NINGUNA', reasonCode: null } };
    expect(sameReportContent(com(om('NINGUNA', [])), com(botao))).toBe(false);
  });
});
