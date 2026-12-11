import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ChatComposer } from './ChatComposer';
import { setupRealI18n } from './chatTestSetup';

setupRealI18n();
const type = (v: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: v } });

describe('ChatComposer', () => {
  it('Enter envia e Shift+Enter quebra linha', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatComposer submitting={false} onSend={onSend} />);
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement;
    type('texto inventado');
    fireEvent.keyDown(ta, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(ta, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('texto inventado');
    await waitFor(() => expect(ta.value).toBe(''));
  });

  it('não envia texto vazio', () => {
    const onSend = vi.fn();
    render(<ChatComposer submitting={false} onSend={onSend} />);
    type('   ');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    fireEvent.click(screen.getByTestId('chat-send'));
    expect(onSend).not.toHaveBeenCalled();
    expect((screen.getByTestId('chat-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('desabilitado enquanto envia', () => {
    render(<ChatComposer submitting onSend={vi.fn()} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByTestId('chat-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('não existe controle de áudio nem de anexo', () => {
    const { container } = render(<ChatComposer submitting={false} onSend={vi.fn()} />);
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(container.querySelectorAll('button').length).toBe(1);
    expect(container.innerHTML).not.toMatch(/audio|adjunt|anexo|attach|microphone/i);
  });
});
