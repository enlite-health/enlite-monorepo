import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';
import { LuzAvatar } from './LuzAvatar';
import { formatTime, type ChatItem } from './chatTimeline';

interface ChatBubbleProps { kind: ChatItem['kind']; text: string; at: string | null; open: boolean; showAvatar: boolean }

// `answer` and `deviation` share one style (RF-5): every bubble from the person is dark.
const PERSON = 'bg-chat-ink text-neutral-50';
const STYLE: Record<ChatItem['kind'], string> = {
  luz: 'bg-white text-neutral-950 border border-neutral-200',
  answer: PERSON,
  deviation: PERSON,
};

export function ChatBubble({ kind, text, at, open, showAvatar }: ChatBubbleProps) {
  const { t, i18n } = useTranslation();
  const luz = kind === 'luz';
  const time = formatTime(at, i18n.language);
  return (
    <div className={`flex max-w-[85%] items-end gap-2 md:max-w-[60%] ${luz ? 'self-start' : 'self-end'}`}>
      {luz && <div data-testid="chat-bubble-avatar" className="w-8 shrink-0">{showAvatar && <LuzAvatar size={32} />}</div>}
      <div
        data-testid="chat-bubble"
        data-kind={kind}
        {...(open && { 'data-open': 'true' })}
        className={`rounded-[13px] px-[10px] py-2 whitespace-pre-wrap ${luz && open ? STYLE.luz.replace('border-neutral-200', 'border-chat-ink-soft') : STYLE[kind]}`}
      >
        <Text as="span" color="inherit" data-clarity-mask>{text}</Text>
        {time && (
          <span className="mt-1 flex items-center justify-end gap-1">
            <Text as="span" size="2xs" color="inherit" data-testid="chat-bubble-time" className={luz ? 'text-neutral-600' : 'text-chat-on-ink-muted'}>{time}</Text>
            {!luz && <Check data-testid="chat-bubble-check" aria-label={t('prescreening.chat.delivered')} className="h-3 w-3 text-chat-on-ink-muted" />}
          </span>
        )}
      </div>
    </div>
  );
}
