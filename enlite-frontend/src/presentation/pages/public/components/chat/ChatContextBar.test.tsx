import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { setupRealI18n, i18n, esJson, ptBRJson } from './chatTestSetup';
import { ChatContextBar } from './ChatContextBar';

setupRealI18n();
const ui = (p: Partial<Parameters<typeof ChatContextBar>[0]> = {}) => (
  <I18nextProvider i18n={i18n}>
    <ChatContextBar strip="Profesión inventada · Zona inventada" progress="Pregunta 1 de 3" typing={false} status="active" {...p} />
  </I18nextProvider>
);

describe('ChatContextBar', () => {
  it.each([['es', esJson], ['pt-BR', ptBRJson]] as const)('%s: pílula traduzida e sem chave crua', async (lng, json) => {
    await i18n.changeLanguage(lng);
    const { container, rerender } = render(ui());
    expect(screen.getByText(json.prescreening.chat.status.active)).toBeTruthy();
    expect(container.textContent).not.toMatch(/prescreening\./);
    rerender(ui({ status: 'done' }));
    expect(screen.getByText(json.prescreening.chat.status.done)).toBeTruthy();
    expect(screen.queryByText(json.prescreening.chat.status.active)).toBeNull();
  });

  it('mostra a faixa e o progresso', () => {
    render(ui());
    expect(screen.getByTestId('chat-job-strip').textContent).toBe('Profesión inventada · Zona inventada');
    expect(screen.getByText('Pregunta 1 de 3')).toBeTruthy();
  });

  it('strip null não quebra e não desenha a faixa', () => {
    render(ui({ strip: null, progress: null }));
    expect(screen.queryByTestId('chat-job-strip')).toBeNull();
    expect(screen.getByText('En curso')).toBeTruthy();
  });

  it('typing troca o progresso por "Escribiendo…"', () => {
    render(ui({ typing: true }));
    expect(screen.getByText('Escribiendo…')).toBeTruthy();
    expect(screen.queryByText('Pregunta 1 de 3')).toBeNull();
  });
});
