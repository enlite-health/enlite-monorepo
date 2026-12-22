import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';
import type { PrescreeningSessionView } from '@domain/entities/PrescreeningSession';
import type { SendError } from '@presentation/hooks/usePrescreeningSession';
import { ChatBubble } from './ChatBubble';
import { ChatComposer, ChatComposerNote, COMPOSER_BAR } from './ChatComposer';
import { ChatContextBar } from './ChatContextBar';
import { ChatDaySeparator } from './ChatDaySeparator';
import { ChatHeader } from './ChatHeader';
import type { ChatStrip } from './chatStrip';
import { buildChatTimeline, groupByDay, lastOfGroup, type LocalCrisis, type LocalDeviation } from './chatTimeline';

const TYPING_MS = 600;

interface Props {
  session: PrescreeningSessionView;
  firstName: string | null;
  localDeviations: ReadonlyMap<number, LocalDeviation>;
  crises: readonly LocalCrisis[];
  strip: ChatStrip | null;
  submitting: boolean;
  sendError: SendError;
  onSend: (text: string) => Promise<boolean>;
  onBack: () => void;
}

export function ChatScreen({ session, firstName, localDeviations, crises, strip, submitting, sendError, onSend, onBack }: Props) {
  const { t, i18n } = useTranslation();
  // DF-5: a no-turn bubble has no time if it was already there on the first render with history; else the instant it appeared in THIS visit (per key).
  const stamps = useRef<Map<string, string | null> | null>(null);
  const built = useMemo(() => buildChatTimeline(session, t, { firstName, localDeviations, crises }), [session, t, firstName, localDeviations, crises]);
  const items = useMemo(() => {
    const first = stamps.current === null;
    const map = (stamps.current ??= new Map());
    return built.map((i) => {
      if (i.at !== null) return i;
      if (!map.has(i.key)) map.set(i.key, first && session.history.length > 0 ? null : new Date().toISOString());
      return { ...i, at: map.get(i.key) ?? null };
    });
  }, [built, session.history.length]);
  // History loads at once; only items added later are revealed one by one (a Luz bubble after "Escribiendo…").
  const [shown, setShown] = useState(items.length);
  const bottom = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    if (shown > items.length) return setShown(items.length);
    if (shown === items.length) return;
    if (items[shown].kind !== 'luz') return setShown(shown + 1);
    const id = setTimeout(() => setShown(shown + 1), TYPING_MS);
    return () => clearTimeout(id);
  }, [shown, items]);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: 'end' }); }, [shown]);
  // RF-9: the list area shrinks (phone keyboard) with no new message: keep the end in view, unless the person scrolled up to reread.
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const near = () => el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
    const onScroll = () => { atEnd.current = near(); };
    const follow = () => { if (atEnd.current) el.scrollTop = el.scrollHeight; };
    el.addEventListener('scroll', onScroll);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(follow);
    ro?.observe(el);
    window.visualViewport?.addEventListener('resize', follow);
    return () => { el.removeEventListener('scroll', onScroll); ro?.disconnect(); window.visualViewport?.removeEventListener('resize', follow); };
  }, []);

  const visible = useMemo(() => items.slice(0, shown), [items, shown]);
  const marks = useMemo(() => groupByDay(visible, new Date(), t, i18n.language), [visible, t, i18n.language]);
  const avatarOn = useMemo(() => new Set(lastOfGroup(visible)), [visible]);

  const typing = shown < items.length && items[shown].kind === 'luz';
  const active = session.activeQuestion;
  // The case sits next to the profession: a provider applies to several cases and must know which one this is.
  const caseLabel = strip?.caseCode ? t('prescreening.chat.entry.caseLabel', { code: strip.caseCode }) : null;
  // The case code never breaks in the middle (nowrap); the separators are plain text, so textContent stays "a · b · c".
  const stripParts = [strip?.profession, caseLabel && <span data-testid="chat-case-code" className="whitespace-nowrap">{caseLabel}</span>, strip?.zone].filter(Boolean);
  const stripText = stripParts.length ? stripParts.map((part, i) => <Fragment key={i}>{i > 0 && ' · '}{part}</Fragment>) : null;

  return (
    // The answers are personal data and Clarity records an identified session.
    <div data-clarity-mask="True" className="flex h-[100dvh] flex-col bg-chat-page">
      <ChatHeader onBack={onBack} />
      <ChatContextBar
        strip={stripText}
        progress={active ? t('prescreening.chat.progress', { current: active.position, total: session.total }) : null}
        typing={typing}
        status={session.state === 'COMPLETED' ? 'done' : 'active'}
      />
      <div ref={list} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-3 md:px-[31px]">
        {visible.map((i, n) => {
          const mark = marks.find((m) => m.beforeKey === i.key);
          const sameAuthor = n > 0 && (visible[n - 1].kind === 'luz') === (i.kind === 'luz');
          return (
            <div key={i.key} className={`flex flex-col ${n === 0 ? '' : sameAuthor ? 'mt-[3px]' : 'mt-[10px]'}`}>
              {mark && <ChatDaySeparator label={mark.label} />}
              <ChatBubble kind={i.kind} text={i.text} at={i.at} open={i.open} showAvatar={avatarOn.has(i.key)} />
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      {sendError !== null && (
        <div className="px-3 text-red-600 md:px-[31px]" data-testid="chat-send-error">
          <Text color="inherit">
            {sendError === 'UPSTREAM_UNAVAILABLE' ? t('prescreening.sendError.unavailable') : t('prescreening.sendError.generic')}
          </Text>
        </div>
      )}
      {active ? <ChatComposer submitting={submitting} onSend={onSend} /> : <div className={COMPOSER_BAR}><ChatComposerNote /></div>}
    </div>
  );
}
