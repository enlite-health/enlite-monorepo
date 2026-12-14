import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ChatComposer } from './ChatComposer';
import i18n from 'i18next';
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

  it('campo com 44px de altura e raio 22px (medida da referência, CA-9)', () => {
    render(<ChatComposer submitting={false} onSend={vi.fn()} />);
    const cls = screen.getByRole('textbox').className;
    expect(cls).toContain('!h-[44px]');
    expect(cls).toContain('!rounded-[22px]');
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

  it('travado enquanto envia, sem desabilitar o campo (desabilitar tira o foco)', () => {
    render(<ChatComposer submitting onSend={vi.fn()} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(true);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
    expect((screen.getByTestId('chat-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('não existe controle de áudio nem de anexo', () => {
    const { container } = render(<ChatComposer submitting={false} onSend={vi.fn()} />);
    expect(container.querySelector('input[type="file"]')).toBeNull();
    expect(container.querySelectorAll('button').length).toBe(1);
    expect(container.innerHTML).not.toMatch(/audio|adjunt|anexo|attach|microphone/i);
  });

  it('botão de enviar tem rótulo acessível e envia no clique', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatComposer submitting={false} onSend={onSend} />);
    type('texto inventado');
    fireEvent.click(screen.getByRole('button', { name: i18n.t('prescreening.chat.send') }));
    expect(onSend).toHaveBeenCalledWith('texto inventado');
    await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(''));
  });

  it('mostra a nota em es e pt-BR', async () => {
    const { rerender } = render(<ChatComposer submitting={false} onSend={vi.fn()} />);
    const es = i18n.t('prescreening.chat.footer');
    expect(screen.getByTestId('chat-composer-note').textContent).toBe(es);
    await act(async () => { await i18n.changeLanguage('pt-BR'); });
    rerender(<ChatComposer submitting={false} onSend={vi.fn()} />);
    const pt = i18n.t('prescreening.chat.footer');
    expect(pt).not.toBe(es);
    expect(screen.getByTestId('chat-composer-note').textContent).toBe(pt);
    await act(async () => { await i18n.changeLanguage('es'); });
  });
});
