import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import type { PrescreeningHistoryTurn, PrescreeningIntent, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';
import { neutralView } from '../../../../../test/prescreeningFixtures';
import { buildChatTimeline, formatTime, groupByDay, lastOfGroup, type ChatItem, type LocalCrisis, type LocalDeviation } from './chatTimeline';

const mk = (lng: 'es' | 'pt-BR') => {
  const i = i18next.createInstance();
  void i.init({ lng, resources: { es: { translation: esJson }, 'pt-BR': { translation: ptBRJson } }, interpolation: { escapeValue: false } });
  return i.t.bind(i) as (k: string, o?: Record<string, unknown>) => string;
};
const t = mk('es');
const Q1 = { id: 'q1', position: 1, text: 'Pergunta um inventada' };
const Q2 = { id: 'q2', position: 2, text: 'Pergunta dois inventada' };
const q1 = 'pergunta um inventada'; // first letter in lower case, as the connector glues it (contract)
type Opts = { firstName: string | null; localDeviations: ReadonlyMap<number, LocalDeviation>; crises?: readonly LocalCrisis[] };
const noLocal: Opts = { firstName: 'Ana', localDeviations: new Map<number, LocalDeviation>() };
const live = (seq: number, speech: string | null, text = 'desvio inventado'): Opts => ({ ...noLocal, localDeviations: new Map([[seq, { text, speech }]]) });
const turn = (seq: number, intent: PrescreeningIntent, o: Partial<PrescreeningHistoryTurn> = {}): PrescreeningHistoryTurn => ({
  seq, intent, question: Q1, target: null, answerText: intent === 'ANSWER' ? 'resposta inventada' : null, at: '2026-12-10T15:00:00.000Z', ...o,
});
const v_ = (o: Partial<PrescreeningSessionView> = {}) => neutralView({ nextQuestion: Q1, activeQuestion: Q1, ...o });
const tail = (view: PrescreeningSessionView, o: Opts, tt = t, n = 2) => buildChatTimeline(view, tt, o).slice(-n).map((i) => [i.kind, i.text]);
const texts = (view: PrescreeningSessionView, tt = t, o: Opts = noLocal) => buildChatTimeline(view, tt, o).map((i) => i.text);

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

  describe('desvio ao vivo com fala do serviço: balão = fala + conector + pergunta exata', () => {
    const cases: [PrescreeningIntent, string, string][] = [
      ['OFF_TOPIC', 'es', `Fala do serviço. Retomando, ${q1}`],
      ['NO_ANSWER', 'es', `Fala do serviço. Para continuar necesito que me respondas: ${q1}`],
      ['NO_ANSWER', 'pt-BR', `Fala do serviço. Para continuar, preciso que você me responda: ${q1}`],
      ['HINT', 'es', `Fala do serviço. Retomando, ${q1}`],
      ['NOT_UNDERSTOOD', 'es', `Fala do serviço. Te la dejo de nuevo: ${q1}`],
      ['REPEAT', 'es', `Fala do serviço. Ahora te consulto la siguiente: ${q1}`],
      ['CHANGE_PREVIOUS', 'es', `Fala do serviço. ${Q1.text}`],
      ['OFF_TOPIC', 'pt-BR', `Fala do serviço. Retomando, ${q1}`],
      ['HINT', 'pt-BR', `Fala do serviço. Retomando, ${q1}`],
      ['NOT_UNDERSTOOD', 'pt-BR', `Fala do serviço. Deixo ela aqui de novo: ${q1}`],
      ['REPEAT', 'pt-BR', `Fala do serviço. Agora vou te perguntar a próxima: ${q1}`],
      ['CHANGE_PREVIOUS', 'pt-BR', `Fala do serviço. ${Q1.text}`],
    ];
    it.each(cases)('%s (%s)', (intent, lng, expected) => {
      const view = v_({ history: [turn(1, intent)] });
      expect(tail(view, live(1, 'Fala do serviço.'), mk(lng as 'es' | 'pt-BR'))).toEqual([['deviation', 'desvio inventado'], ['luz', expected]]);
    });
    it('a web não inventa fala: o texto do serviço vai inteiro, sem acréscimo antes dele', () => {
      const view = v_({ history: [turn(1, 'OFF_TOPIC')] });
      const luz = buildChatTimeline(view, t, live(1, 'Nada que a web escreva')).pop()!;
      expect(luz.text.startsWith('Nada que a web escreva ')).toBe(true);
    });
    it('pergunta que começa com "¿" mantém o "¿" e minusculiza a letra seguinte', () => {
      const Q = { id: 'q9', position: 1, text: '¿Tenés movilidad propia?' };
      const view = v_({ history: [turn(1, 'OFF_TOPIC', { question: Q })], activeQuestion: Q, nextQuestion: Q });
      expect(tail(view, live(1, 'Fala.'))[1][1]).toBe('Fala. Retomando, ¿tenés movilidad propia?');
    });
  });

  describe('inicial da pergunta: minúscula só depois de conector que termina em ":" ou ","', () => {
    const Q = { id: 'q9', position: 1, text: '¿Tenés experiencia con adultos mayores?' };
    const bubble = (intent: PrescreeningIntent, speech: string | null, lng: 'es' | 'pt-BR' = 'es') =>
      buildChatTimeline(v_({ history: [turn(1, intent, { question: Q })], activeQuestion: Q, nextQuestion: Q }), mk(lng), live(1, speech)).pop()!.text;
    it.each(['.', '!', '…'])('CHANGE_PREVIOUS com fala terminando em "%s": a pergunta mantém a inicial do banco (es e pt-BR)', (end) => {
      for (const lng of ['es', 'pt-BR'] as const) expect(bubble('CHANGE_PREVIOUS', `Fala${end}`, lng)).toBe(`Fala${end} ¿Tenés experiencia con adultos mayores?`);
    });
    it('CHANGE_PREVIOUS com speech null: frase segura (termina em ".") e a pergunta com a inicial do banco', () => {
      expect(bubble('CHANGE_PREVIOUS', null)).toBe('Claro, podés cambiarla ahora. ¿Tenés experiencia con adultos mayores?');
      expect(bubble('CHANGE_PREVIOUS', null, 'pt-BR')).toBe('Claro, você pode mudar agora. ¿Tenés experiencia con adultos mayores?');
    });
    it('OFF_TOPIC, HINT, NOT_UNDERSTOOD e REPEAT continuam minusculizando depois do conector', () => {
      expect(bubble('OFF_TOPIC', 'Fala.')).toBe('Fala. Retomando, ¿tenés experiencia con adultos mayores?');
      expect(bubble('HINT', 'Fala.')).toBe('Fala. Retomando, ¿tenés experiencia con adultos mayores?');
      expect(bubble('NOT_UNDERSTOOD', 'Fala.')).toBe('Fala. Te la dejo de nuevo: ¿tenés experiencia con adultos mayores?');
      expect(bubble('REPEAT', 'Fala.', 'pt-BR')).toBe('Fala. Agora vou te perguntar a próxima: ¿tenés experiencia con adultos mayores?');
    });
  });

  describe('speech null: frase segura fixa por intenção (i18n), curta e sem informação', () => {
    const cases: [PrescreeningIntent, 'es' | 'pt-BR', string][] = [
      ['OFF_TOPIC', 'es', `Sobre eso no tengo información. Podés consultarlo con el equipo de reclutamiento. Retomando, ${q1}`],
      ['OFF_TOPIC', 'pt-BR', `Sobre isso não tenho informação. Você pode consultar a equipe de recrutamento. Retomando, ${q1}`],
      ['NO_ANSWER', 'es', `Para continuar necesito que me respondas: ${q1}`],
      ['NO_ANSWER', 'pt-BR', `Para continuar, preciso que você me responda: ${q1}`],
      ['NOT_UNDERSTOOD', 'es', `Te la dejo de nuevo: ${q1}`],
      ['NOT_UNDERSTOOD', 'pt-BR', `Deixo ela aqui de novo: ${q1}`],
      ['HINT', 'es', `Eso depende de vos, no puedo sugerirte una respuesta. Retomando, ${q1}`],
      ['HINT', 'pt-BR', `Isso depende de você, não posso sugerir uma resposta. Retomando, ${q1}`],
      ['REPEAT', 'es', `Ahora te consulto la siguiente: ${q1}`],
      ['REPEAT', 'pt-BR', `Agora vou te perguntar a próxima: ${q1}`],
      ['CHANGE_PREVIOUS', 'es', `Claro, podés cambiarla ahora. ${Q1.text}`],
      ['CHANGE_PREVIOUS', 'pt-BR', `Claro, você pode mudar agora. ${Q1.text}`],
    ];
    it.each(cases)('%s (%s)', (intent, lng, expected) => {
      const view = v_({ history: [turn(1, intent)] });
      expect(tail(view, live(1, null), mk(lng))).toEqual([['deviation', 'desvio inventado'], ['luz', expected]]);
    });
  });

  it('NO_ANSWER com a fala do serviço "¡Hola!": fala + conector + pergunta', () => {
    expect(tail(v_({ history: [turn(1, 'NO_ANSWER')] }), live(1, '¡Hola!'))[1]).toEqual(['luz', `¡Hola! Para continuar necesito que me respondas: ${q1}`]);
  });
  it('intenção desconhecida não lança e mostra a pergunta atual de novo', () => {
    const view = v_({ history: [turn(1, 'XYZ' as PrescreeningIntent)] });
    expect(() => buildChatTimeline(view, t, live(1, null))).not.toThrow();
    expect(tail(view, live(1, null))[1]).toEqual(['luz', Q1.text]);
  });
  it('desvio mais antigo continua com a fala que o serviço deu naquele turno (3 desvios = 3 balões, a pergunta nunca solta)', () => {
    const view = v_({ history: [turn(1, 'OFF_TOPIC'), turn(2, 'NOT_UNDERSTOOD'), turn(3, 'HINT')] });
    const o: Opts = { ...noLocal, localDeviations: new Map([[1, { text: 'a', speech: 'F1.' }], [2, { text: 'b', speech: 'F2.' }], [3, { text: 'c', speech: 'F3.' }]]) };
    const items = buildChatTimeline(view, t, o);
    expect(items.filter((i) => i.kind === 'luz' && i.text === Q1.text)).toHaveLength(1); // só a pergunta inicial
    expect(items.filter((i) => i.kind === 'luz').map((i) => i.text).slice(2)).toEqual([
      `F1. Retomando, ${q1}`, `F2. Te la dejo de nuevo: ${q1}`, `F3. Retomando, ${q1}`,
    ]);
  });
  it('a mesma lista de turnos gera a MESMA linha do tempo duas vezes (remonta igual)', () => {
    const view = v_({ history: [turn(1, 'OFF_TOPIC'), turn(2, 'HINT')] });
    const o: Opts = { ...noLocal, localDeviations: new Map([[1, { text: 'a', speech: 'x.' }], [2, { text: 'b', speech: null }]]) };
    expect(buildChatTimeline(view, t, o)).toEqual(buildChatTimeline(view, t, o));
  });
  it('REPEAT conecta com a pergunta pendente (activeQuestion), sem citar a repetida', () => {
    const view = v_({ history: [turn(1, 'REPEAT', { question: Q2, target: Q1 })], activeQuestion: Q2, nextQuestion: Q2 });
    expect(buildChatTimeline(view, t, live(1, 'Fala.')).pop()!.text).toBe('Fala. Ahora te consulto la siguiente: pergunta dois inventada');
  });

  describe('recarga (DF-47): desvio e fala somem juntos', () => {
    it.each(['OFF_TOPIC', 'NOT_UNDERSTOOD', 'HINT', 'REPEAT'] as const)('%s sem texto local não emite balão', (intent) => {
      expect(texts(v_({ history: [turn(1, intent, { target: Q1 })] }))).toEqual([t('prescreening.chat.greeting', { name: 'Ana' }), Q1.text]);
    });
    it('nenhuma frase segura nem conector aparece na conversa remontada', () => {
      const all = (['OFF_TOPIC', 'NOT_UNDERSTOOD', 'HINT', 'REPEAT'] as const).map((it, k) => turn(k + 1, it));
      for (const lng of ['es', 'pt-BR'] as const) {
        const joined = texts(v_({ history: all }), mk(lng)).join('|');
        expect(joined).not.toMatch(/Retomando|Te la dejo|Ahora te consulto|Deixo ela|Agora vou|no tengo información|não tenho informação|depende de vos|depende de você/);
      }
    });
    it('CHANGE_PREVIOUS sem texto local: a pergunta reaberta aparece sozinha, sem fala da Luz', () => {
      const view = v_({ history: [turn(1, 'ANSWER'), turn(2, 'CHANGE_PREVIOUS', { question: Q2, target: Q1 })], activeQuestion: Q1 });
      expect(tail(view, noLocal, t, 3)).toEqual([['answer', 'resposta inventada'], ['luz', Q2.text], ['luz', Q1.text]]);
    });
  });

  it('troca respondida: a volta à pendente leva ponte (ao vivo e recarregado), nunca a pergunta seca', () => {
    const history = [turn(1, 'ANSWER'), turn(2, 'CHANGE_PREVIOUS', { question: Q2, target: Q1 }), turn(3, 'ANSWER', { question: Q1 })];
    const view = v_({ history, activeQuestion: Q2, nextQuestion: Q2 });
    const bridge = t('prescreening.chat.say.changeSaved.v1', { next: Q2.text });
    for (const local of [noLocal, live(2, 'Fala.')]) {
      const items = buildChatTimeline(view, t, local);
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
    const all: Opts = { ...noLocal, localDeviations: new Map([[1, { text: 'a', speech: null }], [2, { text: 'b', speech: 'F.' }], [3, { text: 'c', speech: null }]]) };
    for (const o of [noLocal, all]) {
      const tx = buildChatTimeline(view, t, o);
      tx.forEach((it, k) => { if (k && it.kind === 'luz' && tx[k - 1].kind === 'luz') expect(it.text.includes(Q1.text) && tx[k - 1].text.includes(Q1.text)).toBe(false); });
    }
  });
  it('COMPLETED fecha com completed.title e completed.body', () => {
    const view = v_({ state: 'COMPLETED', history: [turn(1, 'ANSWER')], activeQuestion: null, nextQuestion: null, answered: 1 });
    const last = buildChatTimeline(view, t, noLocal).pop()!;
    expect(last.key).toBe('closing');
    expect(last.text).toContain(t('prescreening.completed.title'));
    expect(last.text).toContain(t('prescreening.completed.body'));
  });
  it('nenhum texto de saída contém intenção crua nem "en línea"', () => {
    const all: PrescreeningIntent[] = ['ANSWER', 'OFF_TOPIC', 'NOT_UNDERSTOOD', 'REPEAT', 'CHANGE_PREVIOUS', 'HINT'];
    const view = v_({ history: all.map((it, k) => turn(k + 1, it, { target: it === 'REPEAT' || it === 'CHANGE_PREVIOUS' ? Q2 : null })), state: 'COMPLETED', activeQuestion: null });
    for (const lng of ['es', 'pt-BR'] as const) {
      const local = new Map(all.map((_, k) => [k + 1, { text: 'desvio inventado', speech: null }] as [number, LocalDeviation]));
      for (const x of texts(view, mk(lng), { ...noLocal, localDeviations: local })) {
        expect(x).not.toMatch(/ANSWER|OFF_TOPIC|NOT_UNDERSTOOD|REPEAT|CHANGE_PREVIOUS|HINT|CRISIS|en línea|\{\{/);
      }
    }
  });

  describe('CRISIS: acolhimento fixo, sem conector de cobrança, pergunta pendente preservada', () => {
    const ES = 'Lamento mucho lo que estás pasando. Si estás en peligro ahora, llamá al 911. Línea 144: atención por violencia de género, gratis, las 24 horas. Centro de Asistencia al Suicida: 135 desde CABA y Gran Buenos Aires, o (011) 5275-1135 desde todo el país. Cuando quieras, seguimos con las preguntas.';
    const PT = 'Sinto muito pelo que você está passando. Se você está em perigo agora, ligue 190. CVV, apoio emocional gratuito, 24 horas: ligue 188. Central de Atendimento à Mulher: ligue 180. Quando quiser, continuamos com as perguntas.';
    const crisis = (after: number, text = 'mensagem de crise inventada'): Opts => ({ ...noLocal, crises: [{ after, text }] });
    it.each([['es', ES], ['pt-BR', PT]] as const)('texto fixo (%s), sem conector e sem repetir a pergunta', (lng, expected) => {
      const items = buildChatTimeline(v_(), mk(lng), crisis(0));
      expect(items.slice(-2).map((i) => [i.kind, i.text])).toEqual([['deviation', 'mensagem de crise inventada'], ['luz', expected]]);
      const joined = items.map((i) => i.text).join('|');
      expect(joined).not.toMatch(/Retomando|Te la dejo|Ahora te consulto|Deixo ela|Agora vou/);
      expect(items.filter((i) => i.text.includes(Q1.text))).toHaveLength(1); // a pergunta pendente segue na tela, uma vez só
    });
    it('entra depois do último turno gravado e não muda o histórico', () => {
      const view = v_({ history: [turn(1, 'ANSWER')], activeQuestion: Q2, nextQuestion: Q2, answered: 1 });
      const items = buildChatTimeline(view, t, crisis(1));
      expect(items.slice(2).map((i) => [i.kind, i.text])).toEqual([['answer', 'resposta inventada'], ['luz', Q2.text], ['deviation', 'mensagem de crise inventada'], ['luz', ES]]);
    });
    it('duas crises seguidas: dois acolhimentos, na ordem', () => {
      const items = buildChatTimeline(v_(), t, { ...noLocal, crises: [{ after: 0, text: 'um' }, { after: 0, text: 'dois' }] });
      expect(items.slice(2).map((i) => i.text)).toEqual(['um', ES, 'dois', ES]);
    });
    it('recarga: sem crise local, nenhum balão de acolhimento', () => {
      expect(texts(v_({ history: [turn(1, 'ANSWER')], activeQuestion: Q2, nextQuestion: Q2 })).join('|')).not.toContain('Lamento');
    });
  });
});

describe('linha do tempo: hora, dia, aberta, avatar (spec 117 CA-3)', () => {
  const AT = '2026-12-10T15:30:00.000Z'; // 12:30 in -03, whatever the machine zone
  const view = () => v_({ history: [turn(1, 'ANSWER', { at: AT })], activeQuestion: Q2, nextQuestion: Q2, answered: 1 });

  it('turno com at mostra HH:mm; item sem turno reconstruído fica sem hora', () => {
    const items = buildChatTimeline(view(), t, noLocal);
    const ans = items.find((i) => i.kind === 'answer')!;
    expect(ans.at).toBe(AT);
    expect(formatTime(ans.at, 'es')).toBe('12:30');
    expect(items[0].at).toBeNull();
    expect(formatTime(items[0].at, 'es')).toBeNull();
  });
  it('appearedAt informado vai para os itens sem turno', () => {
    const items = buildChatTimeline(view(), t, { ...noLocal, appearedAt: '2026-12-12T10:00:00.000Z' });
    expect(items[0].at).toBe('2026-12-12T10:00:00.000Z');
    expect(items.find((i) => i.kind === 'answer')!.at).toBe(AT);
  });
  it('itens em dois dias geram dois separadores (hoje e ontem/data)', () => {
    const now = new Date('2026-12-12T15:00:00Z');
    const y = '2026-12-11T12:00:00Z';
    const items = [
      { key: 'a', kind: 'luz', text: '', at: y, open: false },
      { key: 'b', kind: 'luz', text: '', at: null, open: false },
      { key: 'c', kind: 'answer', text: '', at: now.toISOString(), open: false },
    ] as ChatItem[];
    const marks = groupByDay(items, now, t, 'es');
    expect(marks).toEqual([
      { key: expect.any(String), label: t('prescreening.chat.day.yesterday'), beforeKey: 'a' },
      { key: expect.any(String), label: t('prescreening.chat.day.today'), beforeKey: 'c' },
    ]);
    const old = groupByDay([{ ...items[0], at: '2026-12-03T12:00:00Z' }], now, t, 'es');
    expect(old[0].label).toBe('3 de diciembre');
  });
  it('virada de dia em -03: 02:30Z é 23:30 do dia anterior (hora e separador no mesmo fuso)', () => {
    const at = '2026-12-12T02:30:00Z';
    expect(formatTime(at, 'es')).toBe('23:30');
    const now = new Date('2026-12-12T15:00:00Z'); // 12:00 on the 12th in -03
    const marks = groupByDay([{ key: 'a', kind: 'luz', text: '', at, open: false }], now, t, 'es');
    expect(marks[0].label).toBe(t('prescreening.chat.day.yesterday')); // 11th in -03, not "today" (12th UTC)
  });
  it('nenhum item com hora: sem separador', () => {
    expect(groupByDay(buildChatTimeline(v_(), t, noLocal), new Date(), t, 'es')).toEqual([]);
  });
  it('open só no último luz ativo; 0 em COMPLETED', () => {
    const active = buildChatTimeline(view(), t, noLocal);
    expect(active.filter((i) => i.open).map((i) => i.key)).toEqual([active.filter((i) => i.kind === 'luz').slice(-1)[0].key]);
    const done = buildChatTimeline(v_({ history: [turn(1, 'ANSWER')], state: 'COMPLETED', activeQuestion: null, nextQuestion: null }), t, noLocal);
    expect(done.filter((i) => i.open)).toHaveLength(0);
  });
  it('lastOfGroup: último luz de cada sequência', () => {
    const items = buildChatTimeline(view(), t, noLocal); // greeting, q1, answer, q2
    expect(lastOfGroup(items)).toEqual(['q-0', 'q-1']);
  });
});
