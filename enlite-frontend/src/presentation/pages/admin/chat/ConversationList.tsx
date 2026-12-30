import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatState } from '@application/use-cases/chat/ChatSession';
import type { ChatConversation } from '@domain/entities/Chat';
import { CONVERSATION_KIND_FILTERS, byLastActivity, unreadOf, visibleConversations } from '@domain/value-objects/chatInbox';
import { ConversationListItem } from './ConversationListItem';

interface Props {
  state: ChatState;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** A read of mine made elsewhere arrives as a receipt, maybe before the list carries it. */
function unreadWithOwnReceipt(conversation: ChatConversation, state: ChatState): number {
  const own = state.receipts[conversation.id]?.find((r) => r.kind === 'read' && r.account === conversation.myAccount);
  return unreadOf({ ...conversation, readSeq: Math.max(conversation.readSeq, own?.seq ?? 0) });
}

export function ConversationList({ state, selectedId, onSelect }: Props): JSX.Element {
  const { t } = useTranslation();
  const [kind, setKind] = useState<(typeof CONVERSATION_KIND_FILTERS)[number]>(CONVERSATION_KIND_FILTERS[0]);
  const items = visibleConversations(state.conversations, kind).sort(byLastActivity);

  return (
    <>
      <div role="group" aria-label={t('admin.chat.filtersLabel')} className="flex flex-wrap gap-2 border-b border-gray-300 p-3">
        {CONVERSATION_KIND_FILTERS.map((filter) => (
          <Button key={filter} variant={kind === filter ? 'primary' : 'outline'} size="dense" aria-pressed={kind === filter} onClick={() => setKind(filter)}>
            {t(`admin.chat.filters.${filter}`)}
          </Button>
        ))}
      </div>
      {items.length === 0 ? (
        <div data-testid="chat-empty" className="space-y-1 p-4">
          <Text size="sm" weight="semibold" color="primary">{t('admin.chat.empty.title')}</Text>
          <Text size="sm" color="primary">{t('admin.chat.empty.message')}</Text>
        </div>
      ) : (
        // `relative` keeps the absolute `sr-only` texts inside this scroll box.
        <ul aria-label={t('admin.chat.listLabel')} className="relative min-h-0 flex-1 overflow-y-auto">
          {items.map((conversation) => (
            <li key={conversation.id}>
              <ConversationListItem
                conversation={conversation}
                caseNumber={conversation.externalRef ? (state.caseNumbers[conversation.externalRef] ?? null) : null}
                unread={unreadWithOwnReceipt(conversation, state)}
                selected={conversation.id === selectedId}
                onSelect={onSelect}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
