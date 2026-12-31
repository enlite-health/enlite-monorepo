/** Right column of the inbox: the chosen conversation (spec 134). Mounted with `key` = conversation id. */
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Text } from '@presentation/components/atoms/Text';
import { AssistantsComposer } from '@presentation/components/features/assistants/AssistantsComposer';
import type { ChatSession, ChatState } from '@application/use-cases/chat/ChatSession';
import type { ChatConversation } from '@domain/entities/Chat';
import { startsNewDay } from '@domain/value-objects/chatDates';
import { authorRoleOf } from '@domain/value-objects/chatInbox';
import { firstNameOf, participantOf } from '@domain/value-objects/chatNames';
import { deliveryOf } from '@domain/value-objects/chatTimeline';
import { ConversationHeader } from './ConversationHeader';
import { ConversationInfoPanel } from './ConversationInfoPanel';
import { ConversationNotice } from './ConversationNotice';
import { DaySeparator } from './DaySeparator';
import { MessageBubble, type BubbleAuthor } from './MessageBubble';
import { useReadOnVisible } from './useReadOnVisible';
import { useTypingIndicator } from './useTypingIndicator';

const MAX_LENGTH = 4000;

interface Props {
  session: ChatSession;
  state: ChatState;
  conversation: ChatConversation;
  onBack: () => void;
}

export function ConversationPane({ session, state, conversation, onBack }: Props): JSX.Element {
  const { t: translate } = useTranslation();
  const t = (key: string): string => translate(`admin.chat.conversation.${key}`);
  const { id, myAccount } = conversation;
  const timeline = state.timelines[id] ?? [];
  const firstSeq = timeline[0]?.seq ?? null;
  const last = timeline[timeline.length - 1];
  const lastKey = last ? (last.seq ?? last.clientId) : null;
  // A refused message grows ("No enviado" + retry) without changing its key.
  const lastStatus = last?.seq === null ? last.status : null;
  const lastMine = [...timeline].reverse().find((e) => e.account === myAccount);
  const [draft, setDraft] = useState('');
  const [exhausted, setExhausted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  /** Distance to the bottom when older messages were asked: keeps the top one in place. */
  const anchor = useRef<number | null>(null);
  const typing = useTypingIndicator(state.typing[id], myAccount, timeline);

  useEffect(() => {
    // A failed open is retried by the session when the connection comes back.
    session.open(id).catch(() => undefined);
  }, [session, id]);
  useReadOnVisible(session, id, state.online && state.openedId === id, Math.max(conversation.lastSeq, last?.seq ?? 0));

  useLayoutEffect(() => {
    anchor.current = null;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastKey, lastStatus]);
  // The offline strip and a taller text box shrink this area: who was at the latest message stays there.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (el.scrollHeight - el.scrollTop - height <= 1) el.scrollTop = el.scrollHeight;
      height = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // The engine sends a page newest first: what arrives above must not leave the latest message out of view.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = anchor.current === null ? el.scrollHeight : el.scrollHeight - anchor.current;
  }, [firstSeq]);

  const loadOlder = async () => {
    const el = scroller.current;
    if (el) anchor.current = el.scrollHeight - el.scrollTop;
    setLoading(true);
    try {
      const { hasMore } = await session.loadOlder(id);
      setExhausted(!hasMore);
    } catch {
      // Offline or refused: the button stays for another try.
    } finally {
      setLoading(false);
    }
  };

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void session.send(id, text);
  };

  const roster = state.rosters[id];
  const ref = conversation.externalRef;
  const caseNumber = ref ? (state.caseNumbers[ref] ?? null) : null;
  const patientName = ref ? state.patientNames[ref] : undefined;
  const authorOf = (account: string): BubbleAuthor => {
    const name = participantOf(roster, account)?.name?.trim() || null;
    const role = t(`roles.${authorRoleOf(conversation, account) ?? 'gone'}`);
    return { uid: account, label: firstNameOf(name) ?? role, isName: name !== null, avatarName: name ?? role };
  };
  const closed = !conversation.canWrite || conversation.state === 'closed';
  const blocked = closed ? t('closed') : state.keyUnavailable[id] ? t('noKey') : null;

  return (
    <div data-testid="chat-conversation-pane" className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ConversationHeader
          conversation={conversation}
          caseNumber={caseNumber}
          patientName={patientName}
          roster={roster}
          infoOpen={infoOpen}
          onToggleInfo={() => setInfoOpen((open) => !open)}
          onBack={onBack}
        />
        <ConversationNotice withBot={conversation.participants.some((p) => p.role === 'bot')} />
        <div ref={scroller} data-testid="chat-scroll" className="min-h-0 flex-1 overflow-y-auto bg-inbox-page px-4 py-6 lg:px-12">
          {firstSeq !== null && firstSeq > 1 && !exhausted && (
            <div className="mb-3 flex justify-center">
              <Button variant="quiet" size="xs" disabled={loading} onClick={() => void loadOlder()}>{t('loadOlder')}</Button>
            </div>
          )}
          <div role="log" aria-live="polite" aria-label={t('messagesLabel')} data-clarity-mask="True" className="grid grid-cols-1 gap-2">
            {timeline.map((entry, index) => {
              const mine = entry.account === myAccount;
              const newDay = startsNewDay(timeline[index - 1]?.sentAt ?? null, entry.sentAt);
              const first = newDay || timeline[index - 1]?.account !== entry.account;
              return (
                <Fragment key={entry.seq ?? entry.clientId}>
                  {newDay && <DaySeparator iso={entry.sentAt} />}
                  <MessageBubble
                    entry={entry}
                    mine={mine}
                    author={!mine && first ? authorOf(entry.account) : null}
                    delivery={entry === lastMine && entry.seq !== null ? deliveryOf(entry, state.receipts[id] ?? [], myAccount) : null}
                    onRetry={(clientId) => void session.retry(id, clientId)}
                  />
                </Fragment>
              );
            })}
          </div>
        </div>
        {/* Always takes its line: showing it must not push the last message out of sight. */}
        <div className="h-6 bg-inbox-page px-4 lg:px-12">{typing && <Text size="xs" color="primary">{t('typing')}</Text>}</div>
        {/* The bottom space keeps the floating assistants button off the send button. */}
        <div className="pb-11">
          {blocked ? (
            <div data-testid="chat-blocked" className="border-t border-inbox-line px-6 py-3">
              <Text size="sm" color="primary">{blocked}</Text>
            </div>
          ) : (
            <AssistantsComposer
              value={draft}
              onChange={(value) => {
                setDraft(value);
                if (value) session.notifyTyping(id);
              }}
              onSubmit={submit}
              focusKey={id}
              sendDisabled={!draft.trim()}
              maxLength={MAX_LENGTH}
              appearance="inbox"
              testIdInput="chat-composer"
              testIdSend="chat-send"
              label={t('placeholder')}
              sendLabel={t('send')}
            />
          )}
        </div>
      </div>
      {infoOpen && (
        <ConversationInfoPanel
          conversation={conversation}
          caseNumber={caseNumber}
          patientName={patientName}
          roster={roster}
          onClose={() => setInfoOpen(false)}
        />
      )}
    </div>
  );
}
