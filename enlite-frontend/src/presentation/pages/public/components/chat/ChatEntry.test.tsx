import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ChatEntry } from './ChatEntry';
import { caseCodeOf } from './chatStrip';
import { i18n, setupRealI18n } from './chatTestSetup';

setupRealI18n();
const LONG = 'Linha inventada um da descricao.\nLinha inventada dois da descricao.\nLinha tres.';
const strip = { profession: 'Cuidador/a', zone: 'Zona Inventada', caseCode: 'EN1411-7030', description: LONG };
const text = () => screen.getByTestId('chat-entry').textContent ?? '';

describe('ChatEntry', () => {
  it('mostra rótulo, título, chip, cards, Sobre el puesto e Comenzar', () => {
    render(<ChatEntry strip={strip} onStart={vi.fn()} />);
    expect(text()).toContain('PRESCREENING');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('¡Hola! Nos gustaría tener una conversación corta para conocerte');
    expect(text()).toContain('Aplicás a Enlite Health');
    for (const s of ['5 min', 'Duración aproximada', 'Por chat', 'Solo texto', 'Sobre el puesto']) expect(text()).toContain(s);
    expect(screen.getByTestId('chat-entry-start').textContent).toBe('Comenzar');
  });

  it('a frase de convite traz o caso', () => {
    render(<ChatEntry strip={strip} onStart={vi.fn()} />);
    expect(screen.getByTestId('chat-entry-invite').textContent).toContain('la búsqueda de CASO EN1411-7030 en Enlite Health');
  });

  it('sem caso: variante da frase sem o caso, nunca null/undefined', () => {
    render(<ChatEntry strip={{ ...strip, caseCode: null }} onStart={vi.fn()} />);
    const t = screen.getByTestId('chat-entry-invite').textContent ?? '';
    expect(t).toContain('Te invitamos a un Pre-Screening en Enlite Health');
    expect(t).not.toMatch(/null|undefined|CASO/);
  });

  it('descrição fica em 3 linhas e o link expande/recolhe com aria-expanded', () => {
    render(<ChatEntry strip={strip} onStart={vi.fn()} />);
    const d = screen.getByTestId('chat-entry-description');
    const toggle = screen.getByTestId('chat-entry-toggle');
    expect(d.className).toContain('line-clamp-3');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toBe('Ver descripción completa');
    fireEvent.click(toggle);
    expect(d.className).not.toContain('line-clamp-3');
    expect(d.className).toContain('whitespace-pre-line');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toBe('Ver menos');
    fireEvent.click(toggle);
    expect(d.className).toContain('line-clamp-3');
  });

  it('sem descrição: profissão · zona e nenhum link', () => {
    render(<ChatEntry strip={{ ...strip, description: null }} onStart={vi.fn()} />);
    expect(screen.queryByTestId('chat-entry-toggle')).toBeNull();
    expect(screen.getByTestId('chat-entry-about').textContent).toContain('Cuidador/a · Zona Inventada');
  });

  it('strip nulo não quebra e não mostra link', () => {
    render(<ChatEntry strip={null} onStart={vi.fn()} />);
    expect(screen.queryByTestId('chat-entry-toggle')).toBeNull();
    expect(text()).not.toMatch(/null|undefined/);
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

  it('pt-BR traduz os textos', async () => {
    await i18n.changeLanguage('pt-BR');
    render(<ChatEntry strip={strip} onStart={vi.fn()} />);
    expect(text()).toContain('Você se candidata a Enlite Health');
    expect(text()).toContain('Somente texto');
    expect(text()).toContain('Sobre a vaga');
    expect(screen.getByTestId('chat-entry-invite').textContent).toContain('a busca de CASO EN1411-7030 na Enlite Health');
    expect(screen.getByTestId('chat-entry-toggle').textContent).toBe('Ver descrição completa');
    expect(screen.getByTestId('chat-entry-start').textContent).toBe('Começar');
  });
});

describe('caseCodeOf (mesmo formato da vaga pública)', () => {
  it('EN + número da vaga; sem caso só o número; sem nada null', () => {
    expect(caseCodeOf(1411, 7030)).toBe('EN1411-7030');
    expect(caseCodeOf(824, 5)).toBe('824-5');
    expect(caseCodeOf(null, 7030)).toBe('7030');
    expect(caseCodeOf(null, null)).toBeNull();
    expect(caseCodeOf(undefined, undefined)).toBeNull();
  });
});
