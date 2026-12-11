import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ChatEntry } from './ChatEntry';
import { i18n, setupRealI18n } from './chatTestSetup';

setupRealI18n();
const strip = { profession: 'Cuidador/a', zone: 'Zona Inventada' };

describe('ChatEntry', () => {
  it('mostra título, 5 min, Sobre el puesto e Comenzar', () => {
    render(<ChatEntry strip={strip} onStart={vi.fn()} />);
    const t = screen.getByTestId('chat-entry').textContent ?? '';
    expect(t).toContain('Preguntas de la vacante');
    expect(t).toContain('5 min');
    expect(t).toContain('Sobre el puesto');
    expect(t).toContain('Cuidador/a');
    expect(t).toContain('Zona Inventada');
    expect(screen.getByTestId('chat-entry-start').textContent).toBe('Comenzar');
  });

  it('não existe "Contanos quién sos"', () => {
    render(<ChatEntry strip={null} onStart={vi.fn()} />);
    expect(document.body.textContent).not.toContain('Contanos quién sos');
  });

  it('Comenzar chama onStart', () => {
    const onStart = vi.fn();
    render(<ChatEntry strip={null} onStart={onStart} />);
    fireEvent.click(screen.getByTestId('chat-entry-start'));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('pt-BR traduz os quatro textos', async () => {
    await i18n.changeLanguage('pt-BR');
    render(<ChatEntry strip={strip} onStart={vi.fn()} />);
    const t = screen.getByTestId('chat-entry').textContent ?? '';
    expect(t).toContain('Pré-screening');
    expect(t).toContain('5 min');
    expect(t).toContain('Sobre a vaga');
    expect(screen.getByTestId('chat-entry-start').textContent).toBe('Começar');
  });
});
