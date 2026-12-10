import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Label } from '@presentation/components/atoms/Label';
import { Text } from '@presentation/components/atoms/Text';
import { Textarea } from '@presentation/components/atoms/Textarea';
import type { SendError } from '@presentation/hooks/usePrescreeningSession';

interface PrescreeningQuestionFormProps {
  current: number;
  total: number;
  questionText: string;
  submitting: boolean;
  sendError: SendError;
  onSubmit: (text: string) => Promise<boolean>;
}

export function PrescreeningQuestionForm({
  current, total, questionText, submitting, sendError, onSubmit,
}: PrescreeningQuestionFormProps) {
  const { t } = useTranslation();
  const [text, setText] = useState('');

  // The text is cleared only after the service accepted it (RF-37): a failed send keeps what was typed.
  const handleSubmit = async () => {
    if (await onSubmit(text)) setText('');
  };

  return (
    // The answer is personal data and Clarity records an identified session.
    <div data-clarity-mask="True" className="flex flex-col gap-4 max-w-[640px]">
      <Text size="sm" color="muted" data-testid="prescreening-progress">
        {t('prescreening.progress', { current, total })}
      </Text>
      <Text size="lg" weight="medium" data-testid="prescreening-question">{questionText}</Text>
      <Label htmlFor="prescreening-answer">{t('prescreening.answerLabel')}</Label>
      <Textarea
        id="prescreening-answer"
        data-testid="prescreening-answer"
        rows={6}
        value={text}
        placeholder={t('prescreening.answerPlaceholder')}
        onChange={(e) => setText(e.target.value)}
      />
      {sendError !== null && (
        <div className="text-red-600" data-testid="prescreening-send-error">
          <Text color="inherit">
            {sendError === 'UPSTREAM_UNAVAILABLE' ? t('prescreening.sendError.unavailable') : t('prescreening.sendError.generic')}
          </Text>
        </div>
      )}
      <Button
        data-testid="prescreening-submit"
        disabled={text.trim() === '' || submitting}
        isLoading={submitting}
        onClick={handleSubmit}
      >
        {t('prescreening.submit')}
      </Button>
    </div>
  );
}
