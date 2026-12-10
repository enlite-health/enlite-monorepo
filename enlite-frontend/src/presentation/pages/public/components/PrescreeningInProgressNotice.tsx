import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { useVacancyTitle } from '@presentation/hooks/useVacancyTitle';
import type { OpenElsewhere } from '@domain/entities/PrescreeningSession';

interface Props {
  open: OpenElsewhere;
  onWithdraw: () => void;
  withdrawing: boolean;
  onContinue: () => void;
}

export function PrescreeningInProgressNotice({ open, onWithdraw, withdrawing, onContinue }: Props) {
  const { t } = useTranslation();
  const vacancy = useVacancyTitle(open.jobPostingId);
  return (
    <div data-testid="prescreening-in-progress" className="flex flex-col items-start gap-4 max-w-[640px]">
      <Heading level={2} weight="semibold" color="primary">{t('prescreening.inProgress.title')}</Heading>
      <Text color="muted">
        {vacancy ? t('prescreening.inProgress.body', { vacancy }) : t('prescreening.inProgress.bodyNoName')}
      </Text>
      <Text data-testid="prescreening-in-progress-progress" color="muted">
        {t('prescreening.inProgress.progress', { answered: open.answered, total: open.total })}
      </Text>
      <div className="flex flex-wrap gap-3">
        <Button variant="ghost" data-testid="prescreening-continue" onClick={onContinue}>
          {t('prescreening.inProgress.continue')}
        </Button>
        <Button variant="primary" data-testid="prescreening-withdraw" onClick={onWithdraw} disabled={withdrawing} isLoading={withdrawing}>
          {t('prescreening.inProgress.withdraw')}
        </Button>
      </div>
    </div>
  );
}
