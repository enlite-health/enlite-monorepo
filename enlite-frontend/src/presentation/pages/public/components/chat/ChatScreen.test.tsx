import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { expectNoRawEnumLeaks } from '../../../../../test/rawEnumLeakGuard';
import { ChatScreen } from './ChatScreen';
import type { LocalCrisis, LocalDeviation } from './chatTimeline';
import { esJson, ptBRJson, i18n, q1, q2, q3, turn, setupRealI18n, view } from './chatTestSetup';

setupRealI18n();
afterEach(() => { vi.useRealTimers(); });

const strip = { profession: 'Cuidador/a', zone: 'Zona Inventada' };
const base = { firstName: 'Ana', localDeviations: new Map<number, LocalDeviation>(), crises: [] as LocalCrisis[], strip, submitting: false, sendError: null, onSend: vi.fn(), onBack: vi.fn() };
const ui = (session = view({ activeQuestion: q1 }), over: Record<string, unknown> = {}) => <ChatScreen {...base} session={session} {...over} />;
const bubbles = () => screen.getAllByTestId('chat-bubble').map((b) => [b.getAttribute('data-kind'), b.firstElementChild?.textContent]);

describe('ChatScreen', () => {
  it('o cabeçalho diz "Luz" e "asistente automático" e nunca "en línea"', () => {
    render(ui());
    const h = screen.getByTestId('chat-header').textContent ?? '';
    expect(h).toContain('Luz');
    expect(h).toContain('asistente automático');
    expect(h).not.toMatch(/en línea/i);
  });

  it('faixa mostra profissão e zona e NÃO o número do caso', () => {
    render(ui(undefined, { strip: { ...strip, case_number: 'CASO-999' } }));
    const s = screen.getByTestId('chat-job-strip').textContent ?? '';
    expect(s).toContain('Cuidador/a');
    expect(s).toContain('Zona Inventada');
    expect(document.body.textContent).not.toContain('CASO-999');
  });

  it('Pregunta N de M vem de activeQuestion.position (a) P2 com answered 1 (b) reaberta P1 com answered 2', () => {
    const a = render(ui(view({ answered: 1, total: 3, activeQuestion: q2, nextQuestion: q2 })));
    expect(screen.getByTestId('chat-progress').textContent).toBe('Pregunta 2 de 3');
    a.unmount();
    render(ui(view({ answered: 2, total: 3, activeQuestion: q1, nextQuestion: q3 })));
    expect(screen.getByTestId('chat-progress').textContent).toBe('Pregunta 1 de 3');
  });

  it('histórico remonta: balões na ordem saudação, pergunta, resposta, pergunta', () => {
    render(ui(view({ answered: 1, activeQuestion: q2, history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'resposta inventada' })] })));
    expect(bubbles()).toEqual([
      ['luz', expect.stringContaining('Ana')], ['luz', q1.text], ['answer', 'resposta inventada'], ['luz', q2.text],
    ]);
  });

  it('desvio mostra a fala do serviço + conector + pergunta, e não o código da intenção', () => {
    const session = view({ activeQuestion: q1, history: [turn({ seq: 1, intent: 'OFF_TOPIC' })] });
    const { container } = render(ui(session, { localDeviations: new Map([[1, { text: 'texto do desvio', speech: 'Fala inventada do serviço.' }]]) }));
    const b = bubbles();
    expect(b).toContainEqual(['deviation', 'texto do desvio']);
    expect(b).toContainEqual(['luz', 'Fala inventada do serviço. Retomando, pergunta inventada um']);
    expect(container.textContent).not.toMatch(/OFF_TOPIC|NOT_UNDERSTOOD|REPEAT|CHANGE_PREVIOUS|HINT/);
    expectNoRawEnumLeaks(container);
  });

  it('crise: balão de acolhimento sem cobrança, pergunta pendente visível e campo de texto ativo', () => {
    const session = view({ activeQuestion: q1, intent: 'CRISIS' });
    const { container } = render(ui(session, { crises: [{ after: 0, text: 'mensagem de crise inventada' }] }));
    const luz = bubbles().filter((x) => x[0] === 'luz').map((x) => x[1]);
    expect(luz).toContain(esJson.prescreening.chat.crisis);
    expect(luz).toContain(q1.text); // a pergunta atual continua na tela, uma vez só
    expect(luz.filter((x) => x === q1.text)).toHaveLength(1);
    expect(luz.join('|')).not.toMatch(/Retomando|Te la dejo|Ahora te consulto/);
    expect(screen.getByTestId('chat-composer')).toBeTruthy();
    expect(container.textContent).not.toMatch(/CRISIS/);
  });

  it('"Escribiendo…" aparece antes do balão novo e não ao carregar o histórico', () => {
    vi.useFakeTimers();
    const loaded = view({ answered: 1, activeQuestion: q2, history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'r' })] });
    const { rerender } = render(ui(loaded));
    expect(screen.queryByTestId('chat-typing')).toBeNull();
    expect(screen.getAllByTestId('chat-bubble').length).toBe(4);
    const next = view({
      answered: 2, activeQuestion: q3,
      history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'r' }), turn({ seq: 2, intent: 'ANSWER', question: q2, answerText: 's' })],
    });
    rerender(ui(next));
    expect(screen.getByTestId('chat-typing').textContent).toContain('Escribiendo');
    expect(bubbles().map((x) => x[1])).toContain('s');
    expect(bubbles().map((x) => x[1])).not.toContain(q3.text);
    act(() => { vi.advanceTimersByTime(600); });
    expect(screen.queryByTestId('chat-typing')).toBeNull();
    expect(bubbles().map((x) => x[1])).toContain(q3.text);
  });

  it('rodapé "Tus respuestas las lee un sistema automático para calificarlas y las ve el equipo de selección."', () => {
    render(ui());
    expect(screen.getByTestId('chat-composer-note').textContent).toBe(esJson.prescreening.chat.footer);
  });

  it('COMPLETED mostra o balão de fecho', () => {
    render(ui(view({ state: 'COMPLETED', answered: 1, activeQuestion: null, nextQuestion: null, history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'r' })] })));
    expect(bubbles()[bubbles().length - 1][1]).toContain('¡Recibimos tus respuestas!');
    expect(screen.queryByTestId('chat-composer')).toBeNull();
  });

  it('pt-BR: desvio com speech null mostra a frase segura e o conector em português, sem espanhol', async () => {
    await i18n.changeLanguage('pt-BR');
    const session = view({ activeQuestion: q1, history: [turn({ seq: 1, intent: 'OFF_TOPIC' })] });
    const { container } = render(ui(session, { localDeviations: new Map([[1, { text: 'texto do desvio', speech: null }]]) }));
    const luz = bubbles().filter((x) => x[0] === 'luz').map((x) => x[1]);
    expect(luz).toContain('Sobre isso não tenho informação. Você pode consultar a equipe de recrutamento. Retomando, pergunta inventada um');
    expect(luz.join(' ')).not.toMatch(/Soy Luz|Te voy|Tus respuestas|Volvamos|Sobre eso/);
    expect(screen.getByTestId('chat-header').textContent).toContain('assistente automático');
    expect(screen.getByTestId('chat-composer-note').textContent).toBe(ptBRJson.prescreening.chat.footer);
    expectNoRawEnumLeaks(container);
  });

  it.each([['es', 'En curso'], ['pt-BR', 'Em andamento']])('CA-8 %s: sem chave crua, pílula ativa, um separador de dia e 1 balão em destaque', async (lng, pill) => {
    await i18n.changeLanguage(lng);
    const session = view({ answered: 1, activeQuestion: q2, history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'resposta inventada' })] });
    const { container } = render(ui(session));
    expect(container.textContent).not.toMatch(/prescreening\./);
    expectNoRawEnumLeaks(container);
    expect(screen.getByTestId('chat-context-bar').textContent).toContain(pill);
    expect(screen.getAllByTestId('chat-day-separator')).toHaveLength(1);
    expect(container.querySelectorAll('[data-open]')).toHaveLength(1);
  });

  it('CA-8: COMPLETED mostra a pílula finalizada e nenhum balão em destaque', () => {
    const { container } = render(ui(view({ state: 'COMPLETED', answered: 1, activeQuestion: null, nextQuestion: null, history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'r' })] })));
    expect(screen.getByTestId('chat-context-bar').textContent).toContain('Finalizado');
    expect(container.querySelectorAll('[data-open]')).toHaveLength(0);
  });

  it('DF-5: sem histórico a saudação mostra a hora desta visita; com histórico fica sem hora', () => {
    const a = render(ui());
    expect(a.container.querySelector('[data-testid="chat-bubble"] [data-testid="chat-bubble-time"]')).not.toBeNull();
    a.unmount();
    const b = render(ui(view({ answered: 1, activeQuestion: q2, history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'r' })] })));
    expect(b.container.querySelectorAll('[data-kind="luz"] [data-testid="chat-bubble-time"]')).toHaveLength(1); // only q2, born from the turn
  });

  it('nota de privacidade: 1 ocorrência em sessão ativa e em COMPLETED', () => {
    const a = render(ui());
    expect(screen.getAllByTestId('chat-composer-note')).toHaveLength(1);
    a.unmount();
    render(ui(view({ state: 'COMPLETED', answered: 1, activeQuestion: null, nextQuestion: null, history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'r' })] })));
    expect(screen.queryByTestId('chat-composer')).toBeNull();
    expect(screen.getAllByTestId('chat-composer-note')).toHaveLength(1);
  });

  it('DF-5: fecho que aparece depois de montar com histórico ganha hora; os sem turno do primeiro render seguem sem hora', () => {
    vi.useFakeTimers();
    const t1 = turn({ seq: 1, intent: 'ANSWER', answerText: 'r' });
    const { rerender, container } = render(ui(view({ answered: 1, activeQuestion: q2, history: [t1] })));
    const luzTimes = () => container.querySelectorAll('[data-kind="luz"] [data-testid="chat-bubble-time"]').length;
    expect(luzTimes()).toBe(1); // only q2, from the turn
    const t2 = turn({ seq: 2, intent: 'ANSWER', question: q2, answerText: 's' });
    rerender(ui(view({ state: 'COMPLETED', answered: 2, activeQuestion: null, nextQuestion: null, history: [t1, t2] })));
    act(() => { vi.advanceTimersByTime(600); });
    const luz = [...container.querySelectorAll('[data-kind="luz"]')];
    expect(luz[luz.length - 1].textContent).toContain('¡Recibimos tus respuestas!');
    expect(luz[luz.length - 1].querySelector('[data-testid="chat-bubble-time"]')).not.toBeNull();
    expect(luz[0].querySelector('[data-testid="chat-bubble-time"]')).toBeNull(); // greeting stays timeless
  });
});
