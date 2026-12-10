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
const v = (o: Partial<PrescreeningSessionView> = {}) => neutralView({ nextQuestion: Q1, activeQuestion: Q1, ...o });
const texts = (view: PrescreeningSessionView, tt = t, o = noLocal) => buildChatTimeline(view, tt, o).map((i) => i.text);

describe('buildChatTimeline', () => {
  it('saudação usa o primeiro nome quando existe', () => {
    expect(texts(v())[0]).toBe(t('prescreening.chat.greeting', { name: 'Ana' }));
    expect(texts(v())[0]).toContain('Ana');
  });
  it('sem nome: greetingNoName', () => {
    expect(texts(v(), t, { ...noLocal, firstName: null })[0]).toBe(t('prescreening.chat.greetingNoName'));
    expect(texts(v(), t, { ...noLocal, firstName: '' })[0]).toBe(t('prescreening.chat.greetingNoName'));
  });
  it('1ª pergunta vem do activeQuestion quando não há turno', () => {
    expect(texts(v())).toEqual([t('prescreening.chat.greeting', { name: 'Ana' }), Q1.text]);
  });
  it('ANSWER vira balão answer seguido da próxima pergunta', () => {
    const items = buildChatTimeline(v({ history: [turn(1, 'ANSWER')], activeQuestion: Q2, nextQuestion: Q2, answered: 1 }), t, noLocal);
    expect(items.slice(2).map((i) => [i.kind, i.text])).toEqual([['answer', 'resposta inventada'], ['luz', Q2.text]]);
  });
  it('OFF_TOPIC usa say.offTopic.v(seq%2)', () => {
    const tx = texts(v({ history: [turn(2, 'OFF_TOPIC')] }));
    expect(tx).toContain(t('prescreening.chat.say.offTopic.v0'));
    expect(texts(v({ history: [turn(1, 'OFF_TOPIC')] }))).toContain(t('prescreening.chat.say.offTopic.v1'));
  });
  it('a mesma lista de turnos gera a MESMA linha do tempo duas vezes (remonta igual)', () => {
    const view = v({ history: [turn(1, 'OFF_TOPIC'), turn(2, 'HINT')] });
    expect(buildChatTimeline(view, t, noLocal)).toEqual(buildChatTimeline(view, t, noLocal));
  });
  it('seq par e seq ímpar escolhem variações diferentes', () => {
    const a = texts(v({ history: [turn(1, 'HINT')] }))[2];
    const b = texts(v({ history: [turn(2, 'HINT')] }))[2];
    expect(a).not.toBe(b);
  });
  it('REPEAT mostra o texto do target na fala', () => {
    expect(texts(v({ history: [turn(1, 'REPEAT', { target: Q2 })] })).join('|')).toContain(Q2.text);
  });
  it('CHANGE_PREVIOUS é seguido da pergunta reaberta', () => {
    const view = v({ history: [turn(1, 'CHANGE_PREVIOUS', { question: Q2, target: Q1 })], activeQuestion: Q1 });
    const tx = texts(view);
    expect(tx[tx.length - 1]).toBe(Q1.text);
    expect(tx[tx.length - 2]).toBe(t('prescreening.chat.say.changePrevious.v1'));
  });
  it('turno com limit true usa say.limit', () => {
    const tx = texts(v({ history: [turn(1, 'OFF_TOPIC', { limit: true })], deviationCount: 3, limitReached: true }));
    expect(tx).toContain(t('prescreening.chat.say.limit.v1'));
    expect(tx).not.toContain(t('prescreening.chat.say.offTopic.v1'));
  });
  it('desvio digitado nesta tela aparece; sem o mapa local (recarga) não aparece e a fala continua', () => {
    const view = v({ history: [turn(1, 'OFF_TOPIC')] });
    const com = buildChatTimeline(view, t, { ...noLocal, localDeviations: new Map([[1, 'texto de desvio inventado']]) });
    expect(com.some((i) => i.kind === 'deviation' && i.text === 'texto de desvio inventado')).toBe(true);
    const sem = buildChatTimeline(view, t, noLocal);
    expect(sem.some((i) => i.kind === 'deviation')).toBe(false);
    expect(sem.map((i) => i.text)).toContain(t('prescreening.chat.say.offTopic.v1'));
  });
  it('COMPLETED fecha com completed.title e completed.body', () => {
    const view = v({ state: 'COMPLETED', history: [turn(1, 'ANSWER')], activeQuestion: null, nextQuestion: null, answered: 1 });
    const items = buildChatTimeline(view, t, noLocal);
    const last = items[items.length - 1];
    expect(last.key).toBe('closing');
    expect(last.text).toContain(t('prescreening.completed.title'));
    expect(last.text).toContain(t('prescreening.completed.body'));
  });
  it('nenhum texto de saída contém intenção crua nem "en línea"', () => {
    const all: PrescreeningIntent[] = ['ANSWER', 'OFF_TOPIC', 'NOT_UNDERSTOOD', 'REPEAT', 'CHANGE_PREVIOUS', 'HINT'];
    const view = v({
      history: all.map((it, k) => turn(k + 1, it, { target: it === 'REPEAT' || it === 'CHANGE_PREVIOUS' ? Q2 : null })),
      state: 'COMPLETED', activeQuestion: null,
    });
    for (const lng of ['es', 'pt-BR'] as const) {
      for (const x of texts(view, mk(lng))) {
        expect(x).not.toMatch(/ANSWER|OFF_TOPIC|NOT_UNDERSTOOD|REPEAT|CHANGE_PREVIOUS|HINT|en línea/);
      }
    }
  });
});
