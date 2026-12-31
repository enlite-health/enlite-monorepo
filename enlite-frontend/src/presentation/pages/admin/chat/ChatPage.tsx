/**
 * `/admin/chat` (spec 134): the coordination inbox. Behind the cell `patient_chat:join`. The chosen conversation is in
 * the query (`?c=`), so the layout does not remount and the session stays connected.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { visibleConversations, CONVERSATION_KIND_FILTERS } from '@domain/value-objects/chatInbox';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { PageContainer } from '@presentation/components/atoms/PageContainer';
import { Text } from '@presentation/components/atoms/Text';
import { InlineLoadingState } from '@presentation/components/molecules/InlineLoadingState/InlineLoadingState';
import { useCellAccess, useHasCell } from '@presentation/hooks/useCellAccess';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import { ConversationList } from './ConversationList';
import { ConversationPane } from './ConversationPane';
import { EmptyConversation } from './EmptyConversation';
import { useChatSession } from './useChatSession';

const ERROR = 'text-red-900';
/** Fills what is left of the window below the page top, so only the columns scroll. */
function useRemainingHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<string>();
  useLayoutEffect(() => {
    const measure = () => {
      if (ref.current) setHeight(`calc(100dvh - ${ref.current.getBoundingClientRect().top}px)`);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  });
  return { ref, height };
}

export function ChatPage(): JSX.Element {
  const { t: translate } = useTranslation();
  const t = (key: string): string => translate(`admin.chat.${key}`);
  const access = useCellAccess('patient_chat');
  const hasCell = useHasCell('patient_chat', 'join');
  const enforcement = useAdminAuthStore((s) => s.authz?.enforcement);
  // With the front engine off, the API decides: its 403 gives the same "Sin acceso".
  const noAccess = access.status === 'ready' && enforcement === 'on' && !hasCell;
  const chat = useChatSession(access.status === 'ready' && !noAccess);
  const [params, setParams] = useSearchParams();
  const { ref, height } = useRemainingHeight();

  // Only a conversation of the list, with a topic, can be on screen.
  const selected = chat.state
    ? visibleConversations(chat.state.conversations, CONVERSATION_KIND_FILTERS[0]).find((c) => c.id === params.get('c') && c.ready)
    : undefined;

  if (access.status === 'idle' || access.status === 'loading') {
    return <PageContainer><InlineLoadingState label={t('loading')} /></PageContainer>;
  }
  if (access.status === 'error') {
    return <PageContainer><Text role="alert" size="sm" weight="medium" color="inherit" className={ERROR}>{t('authzError')}</Text></PageContainer>;
  }
  if (noAccess || chat.status === 'forbidden') {
    return (
      <PageContainer>
        <div data-testid="chat-no-access" role="alert" className="space-y-1">
          <Heading level={1}>{t('noAccess.title')}</Heading>
          <Text size="sm" color="primary">{t('noAccess.message')}</Text>
        </div>
      </PageContainer>
    );
  }

  // The list filter (`?f=`) stays in the query when a conversation opens or closes.
  const select = (id: string | null) =>
    setParams((next) => {
      if (id) next.set('c', id);
      else next.delete('c');
      return next;
    });

  return (
    // `-m-6` cancels the padding of the layout box: the inbox goes to the edges and to the end of the window.
    <div ref={ref} style={{ height }} data-testid="chat-page" className="-m-6 flex min-h-0 flex-col font-atkinson [&_*]:!font-atkinson">
      <nav aria-label={t('breadcrumb.section')} data-testid="chat-breadcrumb" className="flex h-16 shrink-0 items-center gap-2 border-b border-inbox-line bg-white px-8">
        <Text as="span" size="sm" color="inherit" className="!font-atkinson !leading-5 text-inbox-muted">{t('breadcrumb.section')}</Text>
        <Text as="span" size="sm" color="inherit" className="!leading-5 text-inbox-muted" aria-hidden="true">›</Text>
        <Heading level={1} color="inherit" className="!font-atkinson !text-sm !leading-5 text-inbox-ink">{t('breadcrumb.page')}</Heading>
      </nav>
      {chat.status === 'loading' && <InlineLoadingState label={t('loading')} />}
      {chat.status === 'error' && (
        <div role="alert" data-testid="chat-load-error" className="flex flex-col items-start gap-2 p-6">
          <Text size="sm" weight="medium" color="inherit" className={ERROR}>{t('error.title')}</Text>
          <Button variant="outline" size="dense" onClick={chat.retry}>{t('error.retry')}</Button>
        </div>
      )}
      {chat.status === 'ready' && chat.state && (
        <>
          {!chat.state.online && (
            <div role="status" className="bg-[#FFF4D6] px-8 py-2">
              <Text size="sm" weight="medium" color="inherit" className="text-[#5C3B00]">{t('offline')}</Text>
            </div>
          )}
          <div className="flex min-h-0 flex-1 overflow-hidden bg-white">
            <section className={`${selected ? 'hidden lg:flex' : 'flex'} min-h-0 w-full flex-col lg:w-[400px] lg:shrink-0 lg:border-r lg:border-inbox-line`}>
              <ConversationList state={chat.state} selectedId={params.get('c')} onSelect={select} />
            </section>
            {selected && chat.session ? (
              <section className="flex min-h-0 min-w-0 flex-1 flex-col">
                <ConversationPane key={selected.id} session={chat.session} state={chat.state} conversation={selected} onBack={() => select(null)} />
              </section>
            ) : (
              <EmptyConversation state={chat.state} />
            )}
          </div>
        </>
      )}
    </div>
  );
}
