import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChatBubble } from './ChatBubble';
import { formatTime } from './chatTimeline';
import { setupRealI18n, i18n } from './chatTestSetup';

setupRealI18n();
const AT = '2026-12-10T15:07:00.000Z';
const base = { text: 'texto inventado', at: null, open: false, showAvatar: false } as const;
const bubble = () => screen.getByTestId('chat-bubble');
const classes = () => bubble().className;

describe('ChatBubble', () => {
  it('luz: fundo branco, borda neutral-200, texto mascarado, sem hora nem check', () => {
    render(<ChatBubble {...base} kind="luz" />);
    expect(bubble().getAttribute('data-kind')).toBe('luz');
    expect(classes()).toContain('bg-white');
    expect(classes()).toContain('border-neutral-200');
    expect(classes()).not.toContain('border-chat-ink-soft');
    expect(bubble().hasAttribute('data-open')).toBe(false);
    expect(screen.getByText('texto inventado').closest('[data-clarity-mask]')).not.toBeNull();
    expect(screen.queryByTestId('chat-bubble-time')).toBeNull();
    expect(screen.queryByTestId('chat-bubble-check')).toBeNull();
  });

  it('luz aberta: borda chat-ink-soft e data-open', () => {
    render(<ChatBubble {...base} kind="luz" open />);
    expect(classes()).toContain('border-chat-ink-soft');
    expect(classes()).not.toContain('border-neutral-200');
    expect(bubble().getAttribute('data-open')).toBe('true');
  });

  it('luz com at: hora no balao, cor neutral-600, sem check', () => {
    render(<ChatBubble {...base} kind="luz" at={AT} />);
    const time = screen.getByTestId('chat-bubble-time');
    expect(time.textContent).toBe(formatTime(AT, i18n.language));
    expect(time.className).toContain('text-neutral-600');
    expect(screen.queryByTestId('chat-bubble-check')).toBeNull();
  });

  it.each(['answer', 'deviation'] as const)('%s: escuro, direita, hora e UM check com at', (kind) => {
    render(<ChatBubble {...base} kind={kind} at={AT} />);
    expect(bubble().getAttribute('data-kind')).toBe(kind);
    expect(classes()).toContain('bg-chat-ink');
    expect(classes()).toContain('text-neutral-50');
    expect(screen.getByTestId('chat-bubble-time').className).toContain('text-chat-on-ink-muted');
    expect(screen.getAllByTestId('chat-bubble-check')).toHaveLength(1);
    expect(screen.getByLabelText(i18n.t('prescreening.chat.delivered'))).toBeTruthy();
  });

  it.each(['answer', 'deviation'] as const)('%s sem at (enviando): sem hora e sem check', (kind) => {
    render(<ChatBubble {...base} kind={kind} />);
    expect(screen.queryByTestId('chat-bubble-time')).toBeNull();
    expect(screen.queryByTestId('chat-bubble-check')).toBeNull();
  });

  it('answer e deviation tem as mesmas classes de cor', () => {
    const color = (k: 'answer' | 'deviation') => {
      const { unmount } = render(<ChatBubble {...base} kind={k} />);
      const c = classes().split(' ').filter((x) => /^(bg|text|border)-/.test(x)).sort().join(' ');
      unmount();
      return c;
    };
    expect(color('deviation')).toBe(color('answer'));
    expect(color('answer')).not.toMatch(/gray|white/);
  });

  it('avatar so no luz com showAvatar; sem ele reserva o espaco', () => {
    const { rerender, container } = render(<ChatBubble {...base} kind="luz" showAvatar />);
    expect(screen.getByTestId('chat-bubble-avatar').querySelector('[aria-hidden="true"]')).not.toBeNull();
    rerender(<ChatBubble {...base} kind="luz" />);
    const slot = screen.getByTestId('chat-bubble-avatar');
    expect(slot.children).toHaveLength(0);
    expect(slot.className).toContain('w-8');
    rerender(<ChatBubble {...base} kind="answer" showAvatar />);
    expect(container.querySelector('[data-testid="chat-bubble-avatar"]')).toBeNull();
  });

  it('largura maxima 85% e 60% de md', () => {
    const { container } = render(<ChatBubble {...base} kind="luz" />);
    const row = container.firstElementChild as HTMLElement;
    expect(row.className).toContain('max-w-[85%]');
    expect(row.className).toContain('md:max-w-[60%]');
  });
});
