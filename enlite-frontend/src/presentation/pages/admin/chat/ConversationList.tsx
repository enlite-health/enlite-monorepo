import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { CheckCheck } from 'lucide-react';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatState } from '@application/use-cases/chat/ChatSession';
import { INBOX_FILTERS, byLastActivity, filterInbox, previewOf, unreadWithReceipts, type InboxFilter } from '@domain/value-objects/chatInbox';
import { ConversationListItem } from './ConversationListItem';

interface Props {
  state: ChatState;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function ConversationList({ state, selectedId, onSelect }: Props): JSX.Element {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const filter = INBOX_FILTERS.find((value) => value === params.get('f')) ?? 'all';
  const items = filterInbox(state.conversations, filter, selectedId, state.receipts).sort(byLastActivity);

  const choose = (value: InboxFilter) =>
    setParams((next) => {
      if (value === 'all') next.delete('f');
      else next.set('f', value);
      return next;
    });

  return (
    <div data-testid="chat-list" className="flex min-h-0 flex-1 flex-col bg-white">
      <div role="group" aria-label={t('admin.chat.filtersLabel')} className="flex flex-wrap gap-1.5 p-4">
        {INBOX_FILTERS.map((value) => (
          <button
            key={value}
            type="button"
            data-testid={`chat-filter-${value}`}
            aria-pressed={filter === value}
            onClick={() => choose(value)}
            className={`h-8 rounded-full px-3 ${filter === value ? 'bg-white text-inbox-ink shadow-[0_4px_6px_-1px_#0d054b14]' : 'bg-inbox-soft text-inbox-muted'}`}
          >
            <Text as="span" size="sm" weight="medium" color="inherit" className="!font-atkinson !leading-5">
              {t(`admin.chat.filters.${value}`)}
            </Text>
          </button>
        ))}
      </div>
      {items.length === 0 ? (
        filter === 'unread' ? (
          <div data-testid="chat-empty-unread" className="mx-auto flex max-w-[400px] flex-col items-center gap-4 px-8 py-8 text-center">
            <span aria-hidden="true" className="flex h-14 w-14 items-center justify-center rounded-full border border-inbox-line bg-inbox-soft text-inbox-brand">
              <CheckCheck size={24} />
            </span>
            <div className="space-y-3">
              <Text size="xl" weight="semibold" color="inherit" className="!font-atkinson !text-2xl !leading-[30px] text-inbox-ink">
                {t('admin.chat.emptyUnread.title')}
              </Text>
              <Text size="base" color="inherit" className="!font-atkinson !leading-6 text-inbox-muted">
                {t('admin.chat.emptyUnread.message')}
              </Text>
            </div>
          </div>
        ) : (
          <div data-testid="chat-empty" className="space-y-1 p-4">
            <Text size="sm" weight="semibold" color="primary">{t('admin.chat.empty.title')}</Text>
            <Text size="sm" color="primary">{t('admin.chat.empty.message')}</Text>
          </div>
        )
      ) : (
        // `relative` keeps the absolute `sr-only` texts inside this scroll box.
        <ul aria-label={t('admin.chat.listLabel')} className="relative min-h-0 flex-1 overflow-y-auto">
          {items.map((conversation) => {
            const ref = conversation.externalRef ?? '';
            return (
              <li key={conversation.id}>
                <ConversationListItem
                  conversation={conversation}
                  caseNumber={state.caseNumbers[ref] ?? null}
                  patientName={state.patientNames[ref]}
                  preview={previewOf(state.timelines[conversation.id], state.previews[conversation.id])}
                  unread={unreadWithReceipts(conversation, state.receipts)}
                  selected={conversation.id === selectedId}
                  onSelect={onSelect}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
