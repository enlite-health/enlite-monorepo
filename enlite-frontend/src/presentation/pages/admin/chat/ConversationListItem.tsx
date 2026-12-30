import { useTranslation } from 'react-i18next';
import { Badge } from '@presentation/components/atoms/Badge';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatConversation } from '@domain/entities/Chat';
import { formatCaseNumber } from '@domain/value-objects/caseNumberFormat';
import { formatMessageDateTime } from '@presentation/components/features/admin/PatientDetail/conversation/messageDateFormat';

interface Props {
  conversation: ChatConversation;
  caseNumber: number | null;
  unread: number;
  selected: boolean;
  onSelect: (id: string) => void;
}

/** One line of the inbox. No piece of the message: only the case, when and how many. */
export function ConversationListItem({ conversation, caseNumber, unread, selected, onSelect }: Props): JSX.Element {
  const { t, i18n } = useTranslation();
  const number = formatCaseNumber(caseNumber);
  const activity = conversation.lastActivityAt
    ? formatMessageDateTime(conversation.lastActivityAt, i18n.language, t('admin.chat.dateConnector'))
    : t('admin.chat.noActivity');

  return (
    <button
      type="button"
      data-testid="chat-conversation"
      data-conversation-id={conversation.id}
      disabled={!conversation.ready}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(conversation.id)}
      className={`flex w-full items-center justify-between gap-2 border-b border-gray-300 px-4 py-3 text-left enabled:hover:bg-gray-100 disabled:cursor-not-allowed ${selected ? 'bg-[#ECE8F6]' : 'bg-white'}`}
    >
      <span className="min-w-0" data-clarity-mask="True">
        <Text as="span" size="sm" weight="semibold" color="primary" className="block">
          {number ? t('admin.chat.caseLabel', { number }) : t('admin.chat.caseWithoutNumber')}
        </Text>
        <Text as="span" size="xs" color="primary" className="block">
          {conversation.ready ? activity : t('admin.chat.preparing')}
        </Text>
      </span>
      {unread > 0 && (
        <span className="shrink-0">
          <span aria-hidden="true">
            <Badge tone={selected ? 'neutral' : 'brand'}>{unread > 99 ? '99+' : unread}</Badge>
          </span>
          <span className="sr-only">{t('admin.chat.unread', { count: unread })}</span>
        </span>
      )}
    </button>
  );
}
