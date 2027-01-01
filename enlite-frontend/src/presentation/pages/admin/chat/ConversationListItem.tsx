import { useTranslation } from 'react-i18next';
import { PersonAvatar } from '@presentation/components/atoms/PersonAvatar';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatConversation, ChatMessage } from '@domain/entities/Chat';
import { authorRoleOf } from '@domain/value-objects/chatInbox';
import { listTime } from '@domain/value-objects/chatDates';
import { teamAvatarInitials } from '@domain/value-objects/chatNames';
import { caseTitle } from './caseTitle';

interface Props {
  conversation: ChatConversation;
  caseNumber: number | null;
  /** Absent = no name that may be shown. */
  patientName?: string;
  preview: ChatMessage | null;
  unread: number;
  selected: boolean;
  onSelect: (id: string) => void;
}

function previewKey(conversation: ChatConversation, account: string): 'you' | 'member' | 'staff' | 'bot' | 'gone' {
  if (account === conversation.myAccount) return 'you';
  const role = authorRoleOf(conversation, account);
  return role === 'member' || role === 'staff' || role === 'bot' ? role : 'gone';
}

/** One line of the inbox: the team, its newest message, when and how many are unread. */
export function ConversationListItem({ conversation, caseNumber, patientName, preview, unread, selected, onSelect }: Props): JSX.Element {
  const { t, i18n } = useTranslation();
  const time = conversation.lastActivityAt ? listTime(conversation.lastActivityAt, new Date(), i18n.language) : null;

  let line: string | null = null;
  if (!conversation.ready) line = t('admin.chat.preparing');
  else if (preview) {
    line = preview.text === null
      ? t('admin.chat.preview.unavailable')
      : t(`admin.chat.preview.${previewKey(conversation, preview.account)}`, { text: preview.text });
  } else if (!time) line = t('admin.chat.noActivity');

  return (
    <button
      type="button"
      data-testid="chat-conversation"
      data-conversation-id={conversation.id}
      disabled={!conversation.ready}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(conversation.id)}
      className={`flex w-full border-b border-inbox-line px-4 py-3 text-left enabled:hover:bg-inbox-soft disabled:cursor-not-allowed ${selected ? 'bg-inbox-tint' : 'bg-white'}`}
    >
      <span className="flex min-w-0 flex-1 gap-3" data-clarity-mask="True">
        <PersonAvatar
          uid={conversation.id}
          name={patientName ?? ''}
          initials={teamAvatarInitials(patientName ?? null, caseNumber)}
          size={48}
          colorClassName="bg-inbox-tint"
          textClassName="text-inbox-brand"
          className="!font-atkinson !text-sm"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <Text as="span" size="sm" weight="semibold" color="inherit" data-testid="chat-row-title" className={`min-w-0 truncate !font-atkinson !leading-5 text-inbox-ink ${patientName ? 'capitalize' : ''}`}>
              {caseTitle(t, caseNumber, patientName)}
            </Text>
            {time && (
              <Text as="span" size="xs" color="inherit" data-testid="chat-row-time" className={`shrink-0 !font-atkinson !leading-[18px] ${unread > 0 ? 'text-inbox-brand' : 'text-inbox-muted'}`}>
                {time === 'yesterday' ? t('admin.chat.date.yesterday') : time}
              </Text>
            )}
          </span>
          <span className="flex items-center justify-between gap-2">
            {line !== null && (
              <Text as="span" size="sm" color="inherit" data-testid="chat-row-preview" className="min-w-0 truncate !font-atkinson !leading-5 text-inbox-muted">
                {line}
              </Text>
            )}
            {unread > 0 && (
              <span className="ml-auto shrink-0">
                <Text as="span" size="xs" weight="semibold" color="white" aria-hidden="true" data-testid="chat-row-unread" className="flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-inbox-solid px-1.5 !font-atkinson">
                  {unread > 99 ? '99+' : unread}
                </Text>
                <span className="sr-only">{t('admin.chat.unread', { count: unread })}</span>
              </span>
            )}
          </span>
          <span className="block pt-1">
            <Text as="span" size="xs" color="inherit" data-testid="chat-row-channel" className="inline-block rounded-xl border border-inbox-line px-1.5 py-0.5 !font-atkinson !leading-[18px] text-inbox-muted">
              {t('admin.chat.channelApp')}
            </Text>
          </span>
        </span>
      </span>
    </button>
  );
}
