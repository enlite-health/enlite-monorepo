/** Always visible on top of a conversation: what it is for, and whether the virtual assistant is in it. */
import { Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';

export function ConversationNotice({ withBot }: { withBot: boolean }): JSX.Element {
  const { t } = useTranslation();
  return (
    <div data-testid="chat-notice" className="flex items-start gap-2 bg-inbox-tint px-6 py-2 text-inbox-muted">
      <Lock size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
      <div>
        <Text size="xs" color="inherit" className="!leading-[18px]">{t('admin.chat.conversation.notice')}</Text>
        {withBot && <Text size="xs" color="inherit" className="!leading-[18px]">{t('admin.chat.conversation.botNotice')}</Text>}
      </div>
    </div>
  );
}
