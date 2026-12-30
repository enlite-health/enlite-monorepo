/** Always visible on top of a conversation: what it is for, and whether the virtual assistant is in it. */
import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';

export function ConversationNotice({ withBot }: { withBot: boolean }): JSX.Element {
  const { t } = useTranslation();
  return (
    <div data-testid="chat-notice" className="border-b border-gray-300 bg-[#FFF4D6] px-4 py-2 text-[#5C3B00]">
      <Text size="xs" weight="medium" color="inherit">{t('admin.chat.conversation.notice')}</Text>
      {withBot && <Text size="xs" color="inherit">{t('admin.chat.conversation.botNotice')}</Text>}
    </div>
  );
}
