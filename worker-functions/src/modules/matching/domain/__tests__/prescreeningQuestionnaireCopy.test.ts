import { diffQuestionnaireCopy, toQuestionnaireCopyQuestions, type QuestionnaireCopyQuestion } from '../prescreeningQuestionnaireCopy';

const base = (): QuestionnaireCopyQuestion[] =>
  [1, 2, 3].map((n) => ({
    position: n,
    text: `PERGUNTA-SENTINELA-0${n}`,
    expectedResponse: `ESPERADA-SENTINELA-0${n}`,
    weight: 5,
    required: false,
    analyzed: true,
    earlyStoppage: false,
    responseTypes: ['text', 'audio'] as ('text' | 'audio')[],
    lowAnchor: n === 1 ? 'EXEMPLO-SENTINELA-01' : null,
  }));

describe('prescreeningQuestionnaireCopy', () => {
  it('toQuestionnaireCopyQuestions numera de 1 a n pela ordem recebida e mapeia os 9 campos (lowAnchor inclusive; NULL fica null)', () => {
    const out = toQuestionnaireCopyQuestions([
      { question: 'PERGUNTA-SENTINELA-01', desiredResponse: 'ESPERADA-SENTINELA-01', weight: 7, required: true, analyzed: false, earlyStoppage: true, responseType: ['audio'], lowAnchor: 'EXEMPLO-SENTINELA-01' },
      { question: 'PERGUNTA-SENTINELA-02', desiredResponse: 'ESPERADA-SENTINELA-02', weight: 1, required: false, analyzed: true, earlyStoppage: false, responseType: ['text', 'audio'], lowAnchor: null },
    ]);
    expect(out).toEqual([
      { position: 1, text: 'PERGUNTA-SENTINELA-01', expectedResponse: 'ESPERADA-SENTINELA-01', weight: 7, required: true, analyzed: false, earlyStoppage: true, responseTypes: ['audio'], lowAnchor: 'EXEMPLO-SENTINELA-01' },
      { position: 2, text: 'PERGUNTA-SENTINELA-02', expectedResponse: 'ESPERADA-SENTINELA-02', weight: 1, required: false, analyzed: true, earlyStoppage: false, responseTypes: ['text', 'audio'], lowAnchor: null },
    ]);
  });

  it('diff de cópias iguais devolve []', () => {
    expect(diffQuestionnaireCopy(base(), base())).toEqual([]);
  });

  it.each([
    ['text', (q: QuestionnaireCopyQuestion) => { q.text = 'OUTRA'; }],
    ['expectedResponse', (q: QuestionnaireCopyQuestion) => { q.expectedResponse = 'OUTRA'; }],
    ['weight', (q: QuestionnaireCopyQuestion) => { q.weight = 9; }],
    ['required', (q: QuestionnaireCopyQuestion) => { q.required = true; }],
    ['analyzed', (q: QuestionnaireCopyQuestion) => { q.analyzed = false; }],
    ['earlyStoppage', (q: QuestionnaireCopyQuestion) => { q.earlyStoppage = true; }],
    ['responseTypes', (q: QuestionnaireCopyQuestion) => { q.responseTypes = ['text']; }],
  ])('diff acusa %s', (field, mutate) => {
    const received = base();
    mutate(received[1]);
    expect(diffQuestionnaireCopy(base(), received)).toEqual([`2.${field}`]);
  });

  it('a âncora fica fora do diff: o serviço não a devolve, então cópia sem lowAnchor é igual', () => {
    const received = base().map(({ lowAnchor: _drop, ...rest }) => rest);
    expect(diffQuestionnaireCopy(base(), received)).toEqual([]);
  });

  it("diff com quantidade diferente devolve ['count']", () => {
    expect(diffQuestionnaireCopy(base(), base().slice(0, 2))).toEqual(['count']);
  });

  it("diff com posição faltando devolve ['2.missing']", () => {
    const received = base();
    received[1].position = 9;
    expect(diffQuestionnaireCopy(base(), received)).toEqual(['2.missing']);
  });

  it("responseTypes ['audio','text'] contra ['text','audio'] é igual", () => {
    const received = base();
    received[0].responseTypes = ['audio', 'text'];
    expect(diffQuestionnaireCopy(base(), received)).toEqual([]);
  });

  it('o diff nunca devolve o texto da pergunta nem a resposta esperada (sentinelas ausentes)', () => {
    const received = base();
    received[0].text = 'X';
    received[1].expectedResponse = 'Y';
    received[2].position = 7;
    const out = JSON.stringify(diffQuestionnaireCopy(base(), received));
    expect(out).not.toContain('SENTINELA');
    expect(out).toContain('1.text');
  });
});
