/**
 * OmSignalsField (F4A, D842) — a lista de sinais de UM item OM: adicionar/remover linhas, problemas visíveis (vazio, repetido, 21º, > 200) e
 * `data-clarity-mask` nos campos (texto clínico). Componente controlado: o teste mantém o estado como o formulário faz. Rótulos sintéticos.
 */
import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';

const translations = ptBR as Record<string, any>;
function t(key: string, opts?: any): string {
  const value = key.split('.').reduce((o: any, k) => o?.[k], translations);
  return typeof value === 'string' ? value.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => opts?.[k] ?? _) : key;
}
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t, i18n: { language: 'pt-BR' } }) }));

import { OmSignalsField } from '../OmSignalsField';

const tt = (k: string) => (ptBR.therapeuticProjectForm as Record<string, string>)[k];

function Harness({ initial = [] as string[], onRows }: { initial?: string[]; onRows?: (rows: readonly string[]) => void }): JSX.Element {
  const [rows, setRows] = useState<readonly string[]>(initial);
  return <OmSignalsField idPrefix="x" rows={rows} onChange={(r) => { setRows(r); onRows?.(r); }} />;
}
const campo = (i: number) => screen.getByTestId(`om-signal-x-${i}`) as HTMLInputElement;
const adicionar = () => fireEvent.click(screen.getByTestId('om-signal-add-x'));

describe('OmSignalsField', () => {
  it('sem linhas: mostra "nenhum sinal" e a ajuda sem dados de identificação; adicionar abre um campo vazio', () => {
    render(<Harness />);

    expect(screen.getByTestId('om-signals-none-x')).toHaveTextContent(tt('omSignalsNone'));
    expect(screen.getByTestId('om-signals-x')).toHaveTextContent(tt('omSignalsHelp'));
    adicionar();
    expect(campo(0).value).toBe('');
    expect(screen.queryByTestId('om-signals-none-x')).not.toBeInTheDocument();
  });

  it('digitar e remover: o estado acompanha o que o operador escreve', () => {
    const onRows = vi.fn();
    render(<Harness onRows={onRows} />);
    adicionar();
    fireEvent.change(campo(0), { target: { value: 'Señal sintética QA 1' } });
    adicionar();
    fireEvent.change(campo(1), { target: { value: 'Señal sintética QA 2' } });
    expect(onRows).toHaveBeenLastCalledWith(['Señal sintética QA 1', 'Señal sintética QA 2']);
    expect(screen.queryByTestId('om-signals-error-x')).not.toBeInTheDocument(); // controle positivo: lista válida sem aviso
    fireEvent.click(screen.getByTestId('om-signal-remove-x-0'));
    expect(onRows).toHaveBeenLastCalledWith(['Señal sintética QA 2']);
  });

  it('problemas visíveis: vazio, repetido (sem caixa/acento), 201 caracteres e o 21º sinal', () => {
    render(<Harness initial={['Señal sintética QA 1', '']} />);
    expect(screen.getByTestId('om-signals-error-x')).toHaveTextContent(tt('omSignalsErrorEmpty'));
    fireEvent.change(campo(1), { target: { value: 'SEÑAL SINTÉTICA QA 1' } });
    expect(screen.getByTestId('om-signals-error-x')).toHaveTextContent(tt('omSignalsErrorRepeated'));
    fireEvent.change(campo(1), { target: { value: 'a'.repeat(201) } });
    expect(screen.getByTestId('om-signals-error-x')).toHaveTextContent(tt('omSignalsErrorTooLong'));
    fireEvent.change(campo(1), { target: { value: 'Señal sintética QA 2' } });
    expect(screen.queryByTestId('om-signals-error-x')).not.toBeInTheDocument();
  });

  it('o 21º sinal é representável (para o aviso aparecer) e o "adicionar" para aí', () => {
    render(<Harness initial={Array.from({ length: 20 }, (_, i) => `Señal sintética QA ${i + 1}`)} />);
    expect(screen.queryByTestId('om-signals-error-x')).not.toBeInTheDocument(); // 20 passam
    adicionar();
    expect(screen.getByTestId('om-signals-error-x')).toHaveTextContent(tt('omSignalsErrorTooMany'));
    expect((screen.getByTestId('om-signal-add-x') as HTMLButtonElement).disabled).toBe(true);
  });

  it('🔒 texto clínico: todo campo digitável carrega `data-clarity-mask="True"`', () => {
    render(<Harness initial={['Señal sintética QA 1', 'Señal sintética QA 2']} />);

    expect(campo(0).getAttribute('data-clarity-mask')).toBe('True');
    expect(campo(1).getAttribute('data-clarity-mask')).toBe('True');
  });
});
