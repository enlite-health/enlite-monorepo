/**
 * OmSignalsField — a "lista de sinais" de UM objetivo/atividade da escala OM no editor do PTI (D842).
 *
 * O CTM escreve os sinais de conduta que o prestador marcará no informe. É texto CLÍNICO: `data-clarity-mask` em todo campo e texto digitado.
 * Uma linha de texto por sinal (a linha vazia e o 21º são representáveis de propósito: a tela mostra o problema e o formulário bloqueia o envio;
 * a REGRA é do servidor, aqui só se espelham os limites em `omSignalsProblem`). Sem `if` de regra de negócio no componente.
 */
import { useTranslation } from 'react-i18next';
import { Plus, X } from 'lucide-react';
import { OM_SIGNALS_MAX_PER_ITEM, OM_SIGNAL_LABEL_MAX } from '@domain/entities/TherapeuticProject';
import { Input } from '@presentation/components/atoms/Input';
import { Text } from '@presentation/components/atoms/Text';
import { omSignalsProblem, type OmSignalsProblem } from './omSignals';

interface Props {
  /** Prefixo estável dos `data-testid`/`id` (um por item). */
  idPrefix: string;
  rows: readonly string[];
  onChange: (rows: readonly string[]) => void;
  disabled?: boolean;
}

/** Problema → chave i18n (tabela, sem `if` por código). */
const PROBLEM_KEY: Readonly<Record<OmSignalsProblem, string>> = {
  empty: 'omSignalsErrorEmpty',
  repeated: 'omSignalsErrorRepeated',
  tooMany: 'omSignalsErrorTooMany',
  tooLong: 'omSignalsErrorTooLong',
};

/** O front deixa chegar a 21 linhas para MOSTRAR o aviso do limite; o servidor é quem recusa de fato. */
const VISIBLE_ROWS_MAX = OM_SIGNALS_MAX_PER_ITEM + 1;

export function OmSignalsField({ idPrefix, rows, onChange, disabled = false }: Props): JSX.Element {
  const { t } = useTranslation();
  const tt = (key: string, opts?: Record<string, unknown>): string => t(`therapeuticProjectForm.${key}`, opts ?? {});
  const problem = omSignalsProblem(rows);
  const setRow = (index: number, value: string): void => onChange(rows.map((r, i) => (i === index ? value : r)));

  return (
    <div className="flex flex-col gap-2 rounded-lg bg-gray-100 p-3" data-testid={`om-signals-${idPrefix}`}>
      <Text as="span" size="xs" color="primary" className="font-medium">{tt('omSignalsTitle')}</Text>
      <Text as="span" size="xs" color="muted">{tt('omSignalsHelp')}</Text>
      {rows.length === 0 && <Text as="span" size="xs" color="muted" data-testid={`om-signals-none-${idPrefix}`}>{tt('omSignalsNone')}</Text>}
      <ul className="flex flex-col gap-2">
        {rows.map((value, index) => (
          <li key={index} className="flex items-center gap-2">
            <Input
              id={`om-signal-${idPrefix}-${index}`}
              data-testid={`om-signal-${idPrefix}-${index}`}
              data-clarity-mask="True"
              inputSize="compact"
              aria-label={tt('omSignalsRowLabel', { n: index + 1 })}
              maxLength={OM_SIGNAL_LABEL_MAX + 50}
              value={value}
              disabled={disabled}
              onChange={(e) => setRow(index, e.target.value)}
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
              aria-label={tt('omSignalsRemove', { n: index + 1 })}
              data-testid={`om-signal-remove-${idPrefix}-${index}`}
              className="text-gray-700 hover:text-red-600"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        disabled={disabled || rows.length >= VISIBLE_ROWS_MAX}
        onClick={() => onChange([...rows, ''])}
        data-testid={`om-signal-add-${idPrefix}`}
        className="inline-flex items-center gap-1 self-start text-xs font-medium text-gray-800 hover:underline disabled:opacity-50"
      >
        <Plus className="w-3.5 h-3.5" />
        {tt('omSignalsAdd')}
      </button>
      {problem && <Text size="xs" className="text-red-600" role="alert" data-testid={`om-signals-error-${idPrefix}`}>{tt(PROBLEM_KEY[problem])}</Text>}
    </div>
  );
}
