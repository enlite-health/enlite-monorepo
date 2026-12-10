import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { expectNoRawEnumLeaks } from '../../../../../test/rawEnumLeakGuard';
import { ChatScreen } from './ChatScreen';
import { esJson, ptBRJson, i18n, q1, q2, q3, turn, setupRealI18n, view } from './chatTestSetup';

setupRealI18n();
afterEach(() => { vi.useRealTimers(); });

const strip = { profession: 'Cuidador/a', zone: 'Zona Inventada' };
const base = { firstName: 'Ana', localDeviations: new Map<number, string>(), strip, submitting: false, sendError: null, onSend: vi.fn() };
const ui = (session = view({ activeQuestion: q1 }), over: Record<string, unknown> = {}) => <ChatScreen {...base} session={session} {...over} />;
const bubbles = () => screen.getAllByTestId('chat-bubble').map((b) => [b.getAttribute('data-kind'), b.textContent]);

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

  it('desvio mostra a fala do catálogo e não o código da intenção', () => {
    const session = view({ activeQuestion: q1, history: [turn({ seq: 1, intent: 'OFF_TOPIC' })], deviationCount: 1 });
    const { container } = render(ui(session, { localDeviations: new Map([[1, 'texto do desvio']]) }));
    const b = bubbles();
    expect(b).toContainEqual(['deviation', 'texto do desvio']);
    expect(b).toContainEqual(['luz', esJson.prescreening.chat.say.offTopic.v1.replace('{{next}}', q1.text)]);
    expect(container.textContent).not.toMatch(/OFF_TOPIC|NOT_UNDERSTOOD|REPEAT|CHANGE_PREVIOUS|HINT/);
    expectNoRawEnumLeaks(container);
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

  it('rodapé "Tus respuestas solo las ve el equipo de selección"', () => {
    render(ui());
    expect(screen.getByTestId('chat-footer').textContent).toBe('Tus respuestas solo las ve el equipo de selección');
  });

  it('COMPLETED mostra o balão de fecho', () => {
    render(ui(view({ state: 'COMPLETED', answered: 1, activeQuestion: null, nextQuestion: null, history: [turn({ seq: 1, intent: 'ANSWER', answerText: 'r' })] })));
    expect(bubbles()[bubbles().length - 1][1]).toContain('¡Recibimos tus respuestas!');
    expect(screen.queryByTestId('chat-composer')).toBeNull();
  });

  it('pt-BR: mesmo cenário sem texto em espanhol nos balões da Luz', async () => {
    await i18n.changeLanguage('pt-BR');
    const session = view({ activeQuestion: q1, history: [turn({ seq: 1, intent: 'OFF_TOPIC' })], deviationCount: 1 });
    const { container } = render(ui(session, { localDeviations: new Map([[1, 'texto do desvio']]) }));
    const luz = bubbles().filter((x) => x[0] === 'luz').map((x) => x[1]);
    expect(luz).toContain(ptBRJson.prescreening.chat.say.offTopic.v1.replace('{{next}}', q1.text));
    expect(luz.join(' ')).not.toMatch(/Soy Luz|Te voy|Tus respuestas|Volvamos/);
    expect(screen.getByTestId('chat-header').textContent).toContain('assistente automático');
    expect(screen.getByTestId('chat-footer').textContent).toBe(ptBRJson.prescreening.chat.footer);
    expectNoRawEnumLeaks(container);
  });
});
