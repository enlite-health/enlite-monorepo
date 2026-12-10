import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import type { PrescreeningHistoryTurn, PrescreeningIntent } from '@domain/entities/PrescreeningSession';
import { neutralView } from '../../../../../test/prescreeningFixtures';
import { buildChatTimeline, type ChatItem } from './chatTimeline';

/** Prova de leitura: roteiro inventado completo, ao vivo e recarregado, lido balão a balão. TRANSCRIPT=1 imprime. */
const mk = (lng: 'es' | 'pt-BR') => {
  const i = i18next.createInstance();
  void i.init({ lng, resources: { es: { translation: esJson }, 'pt-BR': { translation: ptBRJson } }, interpolation: { escapeValue: false } });
  return i.t.bind(i) as (k: string, o?: Record<string, unknown>) => string;
};
const P1 = { id: 'p1', position: 1, text: '¿Tenés experiencia con adultos mayores?' };
const P2 = { id: 'p2', position: 2, text: '¿Podés trabajar los fines de semana?' };
const P3 = { id: 'p3', position: 3, text: '¿Tenés movilidad propia?' };
const at = '2026-12-10T15:00:00.000Z';
const turn = (seq: number, intent: PrescreeningIntent, question = P1, o: Partial<PrescreeningHistoryTurn> = {}): PrescreeningHistoryTurn =>
  ({ seq, intent, question, target: null, answerText: intent === 'ANSWER' ? `resposta ${seq}` : null, limit: false, at, ...o });

// P1, fora de assunto, resposta P1, P2, troca da P1, resposta nova da P1, "não entendi" na P2, dica, resposta P2, P3, repetir a P1, resposta P3.
const history = [
  turn(1, 'OFF_TOPIC', P1), turn(2, 'ANSWER', P1), turn(3, 'CHANGE_PREVIOUS', P2, { target: P1 }), turn(4, 'ANSWER', P1),
  turn(5, 'NOT_UNDERSTOOD', P2), turn(6, 'HINT', P2), turn(7, 'ANSWER', P2), turn(8, 'REPEAT', P3, { target: P1 }), turn(9, 'ANSWER', P3),
];
const view = neutralView({ state: 'COMPLETED', history, activeQuestion: null, nextQuestion: null, answered: 3, total: 3 });
const live = new Map([[1, 'cuanto pagan?'], [3, 'quiero cambiar la primera'], [5, 'no entendi'], [6, 'cual es la mejor respuesta?'], [8, 'repeti la primera']]);
const who = (i: ChatItem) => (i.kind === 'luz' ? 'Luz' : 'Ella');
const asked = [P1, P2, P3].map((q) => q.text);

describe.each(['es', 'pt-BR'] as const)('roteiro completo (%s)', (lng) => {
  const t = mk(lng);
  const run = (map: Map<number, string>) => buildChatTimeline(view, t, { firstName: 'Ana', localDeviations: map });
  const dump = (label: string, items: ChatItem[]) => {
    if (process.env.TRANSCRIPT) console.log(`\n### ${lng} ${label}\n${items.map((i) => `${who(i)}: ${i.text}`).join('\n')}`);
  };
  it('ao vivo: cada fala da Luz tem a pergunta uma vez só e nada repete a pergunta em balão separado', () => {
    const items = run(live);
    dump('ao vivo', items);
    items.forEach((it, k) => {
      if (it.kind !== 'luz') return;
      expect(asked.filter((q) => it.text.includes(q)).length, it.text).toBeLessThanOrEqual(2);
      expect(it.text.split(/«|»/).length, 'só REPEAT cita entre aspas').toBeLessThanOrEqual(3);
      if (k && items[k - 1].kind === 'luz') expect(items[k - 1].text).not.toBe(it.text);
    });
    expect(items.filter((i) => i.kind === 'deviation')).toHaveLength(5);
  });
  it('recarregado: sem desvio, sem fala solta; só a troca se explica sozinha; nenhuma pergunta duas vezes seguidas', () => {
    const items = run(new Map());
    dump('recarregado', items);
    expect(items.filter((i) => i.kind === 'deviation')).toHaveLength(0);
    const luz = items.filter((i) => i.kind === 'luz').map((i) => i.text);
    expect(luz).toContain(t('prescreening.chat.say.changePreviousAlone.v1', { next: P1.text }));
    expect(luz.some((x) => x.includes(t('prescreening.chat.say.offTopic.v1', { next: '' })))).toBe(false);
    const qs = (i: ChatItem) => asked.filter((q) => i.text.includes(q));
    items.forEach((it, k) => { if (k && it.kind === 'luz' && items[k - 1].kind === 'luz') expect(qs(it).some((q) => qs(items[k - 1]).includes(q)), it.text).toBe(false); });
  });
});
