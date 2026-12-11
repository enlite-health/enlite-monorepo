import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';
import type { PrescreeningSessionView } from '@domain/entities/PrescreeningSession';
import type { SendError } from '@presentation/hooks/usePrescreeningSession';
import { ChatBubble } from './ChatBubble';
import { ChatComposer } from './ChatComposer';
import { ChatHeader } from './ChatHeader';
import type { ChatStrip } from './chatStrip';
import { buildChatTimeline, type LocalCrisis, type LocalDeviation } from './chatTimeline';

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
}

export function ChatScreen({ session, firstName, localDeviations, crises, strip, submitting, sendError, onSend }: Props) {
  const { t } = useTranslation();
  const items = useMemo(
    () => buildChatTimeline(session, t, { firstName, localDeviations, crises }),
    [session, t, firstName, localDeviations, crises],
  );
  // History loads at once; only items added later are revealed one by one (a Luz bubble after "Escribiendo…").
  const [shown, setShown] = useState(items.length);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (shown > items.length) return setShown(items.length);
    if (shown === items.length) return;
    if (items[shown].kind !== 'luz') return setShown(shown + 1);
    const id = setTimeout(() => setShown(shown + 1), TYPING_MS);
    return () => clearTimeout(id);
  }, [shown, items]);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: 'end' }); }, [shown]);

  const typing = shown < items.length && items[shown].kind === 'luz';
  const active = session.activeQuestion;
  const profession = strip?.profession;
  const zone = strip?.zone;

  return (
    // The answers are personal data and Clarity records an identified session.
    <div data-clarity-mask="True" className="flex flex-col gap-4 max-w-[640px]">
      <ChatHeader />
      {(profession || zone) && (
        <Text size="sm" color="muted" data-testid="chat-job-strip">{[profession, zone].filter(Boolean).join(' · ')}</Text>
      )}
      {active && (
        <Text size="sm" color="muted" data-testid="chat-progress">
          {t('prescreening.chat.progress', { current: active.position, total: session.total })}
        </Text>
      )}
      <div className="flex flex-col gap-2">
        {items.slice(0, shown).map((i) => <ChatBubble key={i.key} kind={i.kind} text={i.text} />)}
        {typing && <Text size="sm" color="muted" data-testid="chat-typing">{t('prescreening.chat.typing')}</Text>}
        <div ref={bottom} />
      </div>
      {sendError !== null && (
        <div className="text-red-600" data-testid="chat-send-error">
          <Text color="inherit">
            {sendError === 'UPSTREAM_UNAVAILABLE' ? t('prescreening.sendError.unavailable') : t('prescreening.sendError.generic')}
          </Text>
        </div>
      )}
      {active && <ChatComposer submitting={submitting} onSend={onSend} />}
      <Text size="xs" color="muted" data-testid="chat-footer">{t('prescreening.chat.footer')}</Text>
    </div>
  );
}
