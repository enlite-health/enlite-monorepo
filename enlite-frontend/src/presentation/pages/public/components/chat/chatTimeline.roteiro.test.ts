import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import type { PrescreeningHistoryTurn, PrescreeningIntent } from '@domain/entities/PrescreeningSession';
import { neutralView } from '../../../../../test/prescreeningFixtures';
import { buildChatTimeline, type ChatItem, type LocalDeviation } from './chatTimeline';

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
  ({ seq, intent, question, target: null, answerText: intent === 'ANSWER' ? `resposta ${seq}` : null, at, ...o });

// P1, fora de assunto, resposta P1, P2, troca da P1, resposta nova da P1, "não entendi" na P2, dica, resposta P2, P3, repetir a P1, resposta P3.
const history = [
  turn(1, 'OFF_TOPIC', P1), turn(2, 'ANSWER', P1), turn(3, 'CHANGE_PREVIOUS', P2, { target: P1 }), turn(4, 'ANSWER', P1),
  turn(5, 'NOT_UNDERSTOOD', P2), turn(6, 'HINT', P2), turn(7, 'ANSWER', P2), turn(8, 'REPEAT', P3, { target: P1 }), turn(9, 'ANSWER', P3),
];
const view = neutralView({ state: 'COMPLETED', history, activeQuestion: null, nextQuestion: null, answered: 3, total: 3 });
// Falas inventadas do serviço; seq 5 e 8 chegam com speech null (frase segura fixa de cada intenção).
const live = new Map<number, LocalDeviation>([
  [1, { text: 'cuanto pagan?', speech: 'Fala inventada um.' }], [3, { text: 'quiero cambiar la primera', speech: null }],
  [5, { text: 'no entendi', speech: null }], [6, { text: 'cual es la mejor respuesta?', speech: 'Fala inventada seis.' }],
  [8, { text: 'repeti la primera', speech: 'Fala inventada oito.' }],
]);
const who = (i: ChatItem) => (i.kind === 'luz' ? 'Luz' : 'Ella');
const asked = [P1, P2, P3].map((q) => q.text);

describe.each(['es', 'pt-BR'] as const)('roteiro completo (%s)', (lng) => {
  const t = mk(lng);
  const run = (map: Map<number, LocalDeviation>) => buildChatTimeline(view, t, { firstName: 'Ana', localDeviations: map });
  const dump = (label: string, items: ChatItem[]) => {
    if (process.env.TRANSCRIPT) console.log(`\n### ${lng} ${label}\n${items.map((i) => `${who(i)}: ${i.text}`).join('\n')}`);
  };
  it('ao vivo: cada fala da Luz tem a pergunta uma vez só e nada repete a pergunta em balão separado', () => {
    const items = run(live);
    dump('ao vivo', items);
    items.forEach((it, k) => {
      if (it.kind !== 'luz') return;
      // a pergunta exata vem do banco, com a 1ª letra minúscula, depois do conector; nunca duas vezes no mesmo balão
      expect(asked.filter((q) => it.text.toLowerCase().includes(q.toLowerCase())).length, it.text).toBeLessThanOrEqual(1);
      if (k && items[k - 1].kind === 'luz') expect(items[k - 1].text).not.toBe(it.text);
    });
    expect(items.filter((i) => i.kind === 'deviation')).toHaveLength(5);
  });
  it('recarregado: sem desvio, sem fala e sem conector; nenhuma pergunta duas vezes seguidas', () => {
    const items = run(new Map<number, LocalDeviation>());
    dump('recarregado', items);
    expect(items.filter((i) => i.kind === 'deviation')).toHaveLength(0);
    const luz = items.filter((i) => i.kind === 'luz').map((i) => i.text);
    expect(luz.some((x) => /Fala inventada|Retomando|Te la dejo|Ahora te consulto|Deixo ela|Agora vou/.test(x))).toBe(false);
    const qs = (i: ChatItem) => asked.filter((q) => i.text.includes(q));
    items.forEach((it, k) => { if (k && it.kind === 'luz' && items[k - 1].kind === 'luz') expect(qs(it).some((q) => qs(items[k - 1]).includes(q)), it.text).toBe(false); });
  });
});
