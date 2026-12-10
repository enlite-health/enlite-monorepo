import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';
import { LuzAvatar } from './LuzAvatar';

export function ChatHeader() {
  const { t } = useTranslation();
  return (
    <div data-testid="chat-header" className="flex items-center gap-3">
      <LuzAvatar />
      <div className="flex flex-col">
        <Text weight="semibold" color="primary">{t('prescreening.chat.luzName')}</Text>
        <Text size="xs" color="muted">{t('prescreening.chat.luzRole')}</Text>
      </div>
    </div>
  );
}
