/** The right column while no conversation is chosen. The list filter comes from the query (`?f=`). */
import { Lock, MessageCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatState } from '@application/use-cases/chat/ChatSession';
import { filterInbox } from '@domain/value-objects/chatInbox';

export function EmptyConversation({ state }: { state: ChatState }): JSX.Element {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  // Conversations with something unread, the same set the `unread` filter lists.
  const unread = filterInbox(state.conversations, 'unread', null, state.receipts).length;
  const upToDate = params.get('f') === 'unread' && unread === 0;

  return (
    <section data-testid="chat-empty-panel" className="hidden min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-inbox-page p-6 text-center lg:flex">
      <span aria-hidden="true" className="flex h-16 w-16 items-center justify-center rounded-full border border-inbox-ring bg-inbox-disc text-inbox-brand">
        <MessageCircle size={28} />
      </span>
      <Text size="xl" weight="medium" color="inherit" className="!font-atkinson !leading-7 text-inbox-ink">
        {t('admin.chat.choose')}
      </Text>
      <Text size="sm" color="inherit" className="w-full max-w-[440px] !font-atkinson !leading-5 text-inbox-muted">
        {t(upToDate ? 'admin.chat.panel.upToDate' : 'admin.chat.panel.hint')}
      </Text>
      {!upToDate && (
        <>
          {unread > 0 && (
            <Text as="span" size="xs" color="inherit" className="rounded-full border border-inbox-ring bg-inbox-tint px-3 py-1 !font-atkinson text-inbox-brand">
              {t('admin.chat.panel.unread', { count: unread })}
            </Text>
          )}
          <div className="flex items-start gap-2 text-inbox-muted">
            <Lock size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
            <Text size="xs" color="inherit" className="text-left !font-atkinson !leading-[18px]">
              {t('admin.chat.panel.stored')}
            </Text>
          </div>
        </>
      )}
    </section>
  );
}
