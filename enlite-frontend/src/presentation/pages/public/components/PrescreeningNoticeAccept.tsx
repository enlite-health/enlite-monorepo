import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { noticeTextKey } from '@domain/value-objects/prescreeningNotice';

const CLAUSES = ['automatic', 'review', 'noHealth', 'reminder'] as const;

interface Props {
  version: string;
  accepting: boolean;
  failed: boolean;
  onAccept: () => void;
}

/** Assessment notice with accept (T615). The text is the one of `version` (es / pt-BR); no question is on screen yet. */
export function PrescreeningNoticeAccept({ version, accepting, failed, onAccept }: Props) {
  const { t, i18n } = useTranslation();
  const key = noticeTextKey(version) ?? '';
  // a version may drop the WhatsApp clause: render only the clauses its bucket has
  const clauses = CLAUSES.filter((c) => i18n.exists(`${key}.${c}`));
  return (
    <div data-testid="prescreening-notice" className="flex flex-col items-start gap-4 max-w-[640px]">
      <Heading level={2} weight="semibold" color="primary">{t(`${key}.title`)}</Heading>
      <ul className="list-disc pl-5 flex flex-col gap-2">
        {clauses.map((c) => <li key={c}><Text as="span">{t(`${key}.${c}`)}</Text></li>)}
      </ul>
      {failed && <Text data-testid="prescreening-notice-error" color="muted" role="alert">{t('prescreening.notice.sendError')}</Text>}
      <Button data-testid="prescreening-notice-accept" onClick={onAccept} disabled={accepting}>{t(`${key}.accept`)}</Button>
    </div>
  );
}
