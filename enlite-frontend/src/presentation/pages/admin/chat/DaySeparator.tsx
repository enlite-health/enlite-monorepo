/** Centred label that opens each day of the timeline. */
import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';
import { dayOf } from '@domain/value-objects/chatDates';

export function DaySeparator({ iso }: { iso: string }): JSX.Element {
  const { t, i18n } = useTranslation();
  const day = dayOf(iso, new Date(), i18n.language);
  return (
    <div data-testid="chat-day" className="justify-self-center rounded-xl border border-inbox-line bg-white px-3 py-1.5 text-inbox-muted">
      <Text as="span" size="xs" color="inherit" className="block !leading-[18px]">
        {day === 'today' || day === 'yesterday' ? t(`admin.chat.date.${day}`) : day}
      </Text>
    </div>
  );
}
