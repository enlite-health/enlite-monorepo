import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import type { PrescreeningHistoryTurn, PrescreeningIntent, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';
import { neutralView } from '../../../../../test/prescreeningFixtures';
import { buildChatTimeline } from './chatTimeline';

const mk = (lng: 'es' | 'pt-BR') => {
  const i = i18next.createInstance();
  void i.init({ lng, resources: { es: { translation: esJson }, 'pt-BR': { translation: ptBRJson } }, interpolation: { escapeValue: false } });
  return i.t.bind(i) as (k: string, o?: Record<string, unknown>) => string;
};
const t = mk('es');
const Q1 = { id: 'q1', position: 1, text: 'Pergunta um inventada' };
const Q2 = { id: 'q2', position: 2, text: 'Pergunta dois inventada' };
const noLocal: { firstName: string | null; localDeviations: ReadonlyMap<number, string> } = { firstName: 'Ana', localDeviations: new Map<number, string>() };
const turn = (seq: number, intent: PrescreeningIntent, o: Partial<PrescreeningHistoryTurn> = {}): PrescreeningHistoryTurn => ({
  seq, intent, question: Q1, target: null, answerText: intent === 'ANSWER' ? 'resposta inventada' : null, limit: false, at: '2026-12-10T15:00:00.000Z', ...o,
});
const v_ = (o: Partial<PrescreeningSessionView> = {}) => neutralView({ nextQuestion: Q1, activeQuestion: Q1, ...o });
const texts = (view: PrescreeningSessionView, tt = t, o = noLocal) => buildChatTimeline(view, tt, o).map((i) => i.text);

describe('buildChatTimeline', () => {
  it('saudação usa o primeiro nome quando existe', () => {
    expect(texts(v_())[0]).toBe(t('prescreening.chat.greeting', { name: 'Ana' }));
    expect(texts(v_())[0]).toContain('Ana');
  });
  it('sem nome: greetingNoName', () => {
    expect(texts(v_(), t, { ...noLocal, firstName: null })[0]).toBe(t('prescreening.chat.greetingNoName'));
    expect(texts(v_(), t, { ...noLocal, firstName: '' })[0]).toBe(t('prescreening.chat.greetingNoName'));
  });
  it('1ª pergunta vem do activeQuestion quando não há turno', () => {
    expect(texts(v_())).toEqual([t('prescreening.chat.greeting', { name: 'Ana' }), Q1.text]);
  });
  it('ANSWER vira balão answer seguido da próxima pergunta', () => {
    const items = buildChatTimeline(v_({ history: [turn(1, 'ANSWER')], activeQuestion: Q2, nextQuestion: Q2, answered: 1 }), t, noLocal);
    expect(items.slice(2).map((i) => [i.kind, i.text])).toEqual([['answer', 'resposta inventada'], ['luz', Q2.text]]);
  });
  it('OFF_TOPIC ao vivo: UM balão da Luz com a fala e a pergunta pendente (variação seq%2)', () => {
    for (const [seq, v] of [[2, 'v0'], [1, 'v1']] as const) {
      const view = v_({ history: [turn(seq, 'OFF_TOPIC')] });
      const items = buildChatTimeline(view, t, { ...noLocal, localDeviations: new Map([[seq, 'desvio inventado']]) });
      expect(items.slice(2).map((i) => [i.kind, i.text])).toEqual([
        ['deviation', 'desvio inventado'], ['luz', t(`prescreening.chat.say.offTopic.${v}`, { next: Q1.text })],
      ]);
    }
  });
  it('a pergunta nunca sai em balão separado depois de um desvio (3 desvios = 3 falas, 1 cópia por fala)', () => {
    const view = v_({ history: [turn(1, 'OFF_TOPIC'), turn(2, 'NOT_UNDERSTOOD'), turn(3, 'HINT')] });
    const local = new Map([[1, 'a'], [2, 'b'], [3, 'c']]);
    const items = buildChatTimeline(view, t, { ...noLocal, localDeviations: local });
    expect(items.filter((i) => i.kind === 'luz' && i.text === Q1.text)).toHaveLength(1); // só a pergunta inicial
    expect(items.filter((i) => i.kind === 'luz' && i.text.includes(Q1.text))).toHaveLength(4);
  });
  it('a mesma lista de turnos gera a MESMA linha do tempo duas vezes (remonta igual)', () => {
    const view = v_({ history: [turn(1, 'OFF_TOPIC'), turn(2, 'HINT')] });
    const o = { ...noLocal, localDeviations: new Map([[1, 'a'], [2, 'b']]) };
    expect(buildChatTimeline(view, t, o)).toEqual(buildChatTimeline(view, t, o));
  });
  it('seq par e seq ímpar escolhem variações diferentes', () => {
    const at = (seq: number) => buildChatTimeline(v_({ history: [turn(seq, 'HINT')] }), t, { ...noLocal, localDeviations: new Map([[seq, 'x']]) })[3].text;
    expect(at(1)).not.toBe(at(2));
  });
  it('REPEAT cita o target e reconduz à pendente', () => {
    const view = v_({ history: [turn(1, 'REPEAT', { question: Q2, target: Q1 })], activeQuestion: Q2, nextQuestion: Q2 });
    const luz = buildChatTimeline(view, t, { ...noLocal, localDeviations: new Map([[1, 'x']]) }).pop()!;
    expect(luz.text).toBe(t('prescreening.chat.say.repeat.v1', { question: Q1.text, next: Q2.text }));
    expect(luz.text).toContain(Q1.text);
    expect(luz.text).toContain(Q2.text);
  });
  it('REPEAT sem target (ou do mesmo alvo da pendente) não deixa {{question}} cru nem cita duas vezes', () => {
    for (const target of [null, Q1]) {
      for (const lng of ['es', 'pt-BR'] as const) {
        const view = v_({ history: [turn(1, 'REPEAT', { target })] });
        const luz = buildChatTimeline(view, mk(lng), { ...noLocal, localDeviations: new Map([[1, 'x']]) }).pop()!;
        expect(luz.text).not.toMatch(/\{\{|undefined/);
        expect(luz.text.split(Q1.text)).toHaveLength(2);
      }
    }
  });
  it('CHANGE_PREVIOUS ao vivo: UM balão que traz a pergunta reaberta', () => {
    const view = v_({ history: [turn(1, 'CHANGE_PREVIOUS', { question: Q2, target: Q1 })], activeQuestion: Q1 });
    const items = buildChatTimeline(view, t, { ...noLocal, localDeviations: new Map([[1, 'quero trocar']]) });
    expect(items.slice(-2).map((i) => [i.kind, i.text])).toEqual([
      ['deviation', 'quero trocar'], ['luz', t('prescreening.chat.say.changePrevious.v1', { next: Q1.text })],
    ]);
  });
  it('turno com limit true usa say.limit (e some sem texto local)', () => {
    const view = v_({ history: [turn(1, 'OFF_TOPIC', { limit: true })], deviationCount: 3, limitReached: true });
    const tx = buildChatTimeline(view, t, { ...noLocal, localDeviations: new Map([[1, 'x']]) }).map((i) => i.text);
    expect(tx).toContain(t('prescreening.chat.say.limit.v1', { next: Q1.text }));
    expect(tx.join('|')).not.toContain(t('prescreening.chat.say.offTopic.v1', { next: Q1.text }));
    expect(texts(view)).toEqual([t('prescreening.chat.greeting', { name: 'Ana' }), Q1.text]);
  });
  it('recarga (sem texto local): desvio OFF_TOPIC/NOT_UNDERSTOOD/HINT/REPEAT/limit some por inteiro', () => {
    for (const intent of ['OFF_TOPIC', 'NOT_UNDERSTOOD', 'HINT', 'REPEAT'] as const) {
      expect(texts(v_({ history: [turn(1, intent, { target: Q1 })] }))).toEqual([t('prescreening.chat.greeting', { name: 'Ana' }), Q1.text]);
    }
  });
  it('recarga: CHANGE_PREVIOUS sem texto local vira UM balão que se explica sozinho', () => {
    const view = v_({ history: [turn(1, 'ANSWER'), turn(2, 'CHANGE_PREVIOUS', { question: Q2, target: Q1 })], activeQuestion: Q1 });
    const items = buildChatTimeline(view, t, noLocal);
    expect(items.slice(-3).map((i) => [i.kind, i.text])).toEqual([
      ['answer', 'resposta inventada'], ['luz', Q2.text], ['luz', t('prescreening.chat.say.changePreviousAlone.v0', { next: Q1.text })],
    ]);
  });
  it('troca respondida: a volta à pendente leva ponte (ao vivo e recarregado), nunca a pergunta seca', () => {
    const history = [
      turn(1, 'ANSWER'), turn(2, 'CHANGE_PREVIOUS', { question: Q2, target: Q1 }), turn(3, 'ANSWER', { question: Q1 }),
    ];
    const view = v_({ history, activeQuestion: Q2, nextQuestion: Q2 });
    const bridge = t('prescreening.chat.say.changeSaved.v1', { next: Q2.text });
    for (const local of [new Map<number, string>(), new Map([[2, 'quero trocar']])]) {
      const items = buildChatTimeline(view, t, { ...noLocal, localDeviations: local });
      expect(items[items.length - 1]).toMatchObject({ kind: 'luz', text: bridge });
      expect(items.filter((i) => i.text === Q2.text)).toHaveLength(1); // só a 1ª vez que a P2 foi feita
    }
  });
  it('sem troca, a próxima pergunta depois de ANSWER continua seca (sem ponte)', () => {
    const view = v_({ history: [turn(1, 'ANSWER')], activeQuestion: Q2, nextQuestion: Q2 });
    expect(texts(view).pop()).toBe(Q2.text);
  });
  it('nunca dois balões seguidos da Luz com a mesma pergunta, ao vivo e recarregado', () => {
    const history = [turn(1, 'OFF_TOPIC'), turn(2, 'HINT'), turn(3, 'CHANGE_PREVIOUS', { question: Q1, target: Q1 })];
    const view = v_({ history, activeQuestion: Q1 });
    for (const local of [new Map<number, string>(), new Map([[1, 'a'], [2, 'b'], [3, 'c']])]) {
      const tx = buildChatTimeline(view, t, { ...noLocal, localDeviations: local });
      tx.forEach((it, k) => { if (k && it.kind === 'luz' && tx[k - 1].kind === 'luz') expect(it.text.includes(Q1.text) && tx[k - 1].text.includes(Q1.text)).toBe(false); });
    }
  });
  it('COMPLETED fecha com completed.title e completed.body', () => {
    const view = v_({ state: 'COMPLETED', history: [turn(1, 'ANSWER')], activeQuestion: null, nextQuestion: null, answered: 1 });
    const items = buildChatTimeline(view, t, noLocal);
    const last = items[items.length - 1];
    expect(last.key).toBe('closing');
    expect(last.text).toContain(t('prescreening.completed.title'));
    expect(last.text).toContain(t('prescreening.completed.body'));
  });
  it('nenhum texto de saída contém intenção crua nem "en línea"', () => {
    const all: PrescreeningIntent[] = ['ANSWER', 'OFF_TOPIC', 'NOT_UNDERSTOOD', 'REPEAT', 'CHANGE_PREVIOUS', 'HINT'];
    const view = v_({
      history: all.map((it, k) => turn(k + 1, it, { target: it === 'REPEAT' || it === 'CHANGE_PREVIOUS' ? Q2 : null })),
      state: 'COMPLETED', activeQuestion: null,
    });
    for (const lng of ['es', 'pt-BR'] as const) {
      const local = new Map(all.map((_, k) => [k + 1, 'desvio inventado'] as [number, string]));
      for (const x of texts(view, mk(lng), { ...noLocal, localDeviations: local })) {
        expect(x).not.toMatch(/ANSWER|OFF_TOPIC|NOT_UNDERSTOOD|REPEAT|CHANGE_PREVIOUS|HINT|en línea/);
      }
    }
  });
});
