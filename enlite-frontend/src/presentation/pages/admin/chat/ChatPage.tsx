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
import { useChatSession } from './useChatSession';

const ERROR = 'text-red-900';
// The bottom padding of the layout box around the page (`p-6`).
const BOTTOM_GAP = 24;

/** Fills what is left of the window below the page top, so only the columns scroll. */
function useRemainingHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<string>();
  useLayoutEffect(() => {
    const measure = () => {
      if (ref.current) setHeight(`calc(100dvh - ${ref.current.getBoundingClientRect().top + BOTTOM_GAP}px)`);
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

  return (
    <div ref={ref} style={{ height }} data-testid="chat-page" className="flex min-h-0 flex-col gap-3">
      <Heading level={1}>{t('title')}</Heading>
      {chat.status === 'loading' && <InlineLoadingState label={t('loading')} />}
      {chat.status === 'error' && (
        <div role="alert" data-testid="chat-load-error" className="flex flex-col items-start gap-2">
          <Text size="sm" weight="medium" color="inherit" className={ERROR}>{t('error.title')}</Text>
          <Button variant="outline" size="dense" onClick={chat.retry}>{t('error.retry')}</Button>
        </div>
      )}
      {chat.status === 'ready' && chat.state && (
        <>
          {!chat.state.online && (
            <div role="status" className="rounded-lg bg-[#FFF4D6] px-4 py-2">
              <Text size="sm" weight="medium" color="inherit" className="text-[#5C3B00]">{t('offline')}</Text>
            </div>
          )}
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-lg border border-gray-600 bg-white">
            <section className={`${selected ? 'hidden lg:flex' : 'flex'} min-h-0 w-full flex-col lg:w-80 lg:shrink-0 lg:border-r lg:border-gray-300`}>
              <ConversationList state={chat.state} selectedId={params.get('c')} onSelect={(c) => setParams({ c })} />
            </section>
            {selected && chat.session ? (
              <section className="flex min-h-0 min-w-0 flex-1 flex-col">
                <ConversationPane key={selected.id} session={chat.session} state={chat.state} conversation={selected} onBack={() => setParams({})} />
              </section>
            ) : (
              <section className="hidden min-h-0 flex-1 items-center justify-center p-6 lg:flex">
                <Text size="sm" color="primary">{t('choose')}</Text>
              </section>
            )}
          </div>
        </>
      )}
    </div>
  );
}
