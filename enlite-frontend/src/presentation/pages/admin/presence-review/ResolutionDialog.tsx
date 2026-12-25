import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Input } from '@presentation/components/atoms/Input';
import { Label } from '@presentation/components/atoms/Label';
import { Text } from '@presentation/components/atoms/Text';
import { RESOLUTION_CODES, type PresenceDecision, type ResolutionCode } from '@infrastructure/http/AdminPresenceReviewApiService';

interface Props {
  decision: PresenceDecision;
  enviando: boolean;
  /** Chave de i18n do erro da API, já traduzida pelo chamador via `presenceReviewErrorKey`. */
  erroKey: string | null;
  onConfirmar: (code: ResolutionCode) => void;
  onCancelar: () => void;
}

/**
 * A decisão da exceção de lugar EXIGE o código de resolução (lista fechada de 5, §3.5): nenhum vem marcado e o botão só habilita com um escolhido
 * (o backend também recusa sem código, com 400 — a tela não depende disso). Molde: `DecisaoModal` dos pedidos do Sol (`pedidos-ia`).
 * Tinta `primary`/`tertiary`/`red-900` (>= 7:1 sobre branco): a escala `gray-*` desta casa tem alpha e não serve para texto.
 * O DS não tem atom de rádio: usa `Input type="radio"` com o tamanho sobrescrito por `!` (ver CLAUDE.md do front, §Tipografia).
 */
export function ResolutionDialog({ decision, enviando, erroKey, onConfirmar, onCancelar }: Props): JSX.Element {
  const { t } = useTranslation();
  const [code, setCode] = useState<ResolutionCode | null>(null);
  const titleId = useId();
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancelar();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancelar]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="presence-dialog" className="w-full max-w-lg rounded-card bg-white p-5 shadow-large">
        <Heading level={3} as="h2" id={titleId}>{t(`admin.presenceReview.dialog.title.${decision}`)}</Heading>
        <fieldset className="mt-3">
          <legend>
            <Text as="span" size="sm" weight="medium" color="primary">{t('admin.presenceReview.dialog.legend')}</Text>
          </legend>
          <div className="mt-2 space-y-2">
            {RESOLUTION_CODES.map((c, i) => (
              <Label
                key={c}
                size="compact"
                className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-input border border-gray-600 px-3 !text-sm"
              >
                <Input
                  ref={i === 0 ? firstRef : undefined}
                  type="radio"
                  name="presence-resolution"
                  value={c}
                  checked={code === c}
                  onChange={() => setCode(c)}
                  data-testid={`presence-resolution-${c}`}
                  inputSize="dense"
                  className="!h-4 !w-4 !p-0 shrink-0"
                />
                {t(`admin.presenceReview.resolution.${c}`)}
              </Label>
            ))}
          </div>
        </fieldset>
        {code === null && (
          <Text size="xs" color="tertiary" className="mt-2" data-testid="presence-dialog-required">{t('admin.presenceReview.dialog.required')}</Text>
        )}
        {erroKey && <Text role="alert" data-testid="presence-dialog-error" size="sm" weight="medium" color="inherit" className="mt-2 text-red-900">{t(erroKey)}</Text>}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" size="dense" onClick={onCancelar}>
            {t('admin.presenceReview.dialog.cancel')}
          </Button>
          <Button variant="primary" size="dense" data-testid="presence-dialog-confirm" disabled={code === null || enviando} onClick={() => code && onConfirmar(code)}>
            {t('admin.presenceReview.dialog.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}
