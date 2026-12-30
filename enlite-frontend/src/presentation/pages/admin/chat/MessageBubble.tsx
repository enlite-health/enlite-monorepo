/** One message. The text is a plain React text node: no HTML, markdown or automatic link. */
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Text } from '@presentation/components/atoms/Text';
import { bubbleClass } from '@presentation/components/features/assistants/assistantsStyles';
import { getInstantParts } from '@presentation/utils/dateTimeFormat';
import type { ChatDelivery, ChatTimelineEntry } from '@domain/entities/Chat';

interface Props {
  entry: ChatTimelineEntry;
  mine: boolean;
  /** Author's role, only on the first message of a sequence of someone else. */
  author: string | null;
  /** Only on my last message. */
  delivery: ChatDelivery | null;
  onRetry: (clientId: string) => void;
}

const two = (n: number) => String(n).padStart(2, '0');

export function MessageBubble({ entry, mine, author, delivery, onRetry }: Props): JSX.Element {
  const { t: translate } = useTranslation();
  const t = (key: string): string => translate(`admin.chat.conversation.${key}`);
  const parts = getInstantParts(entry.sentAt);
  const time = parts ? `${two(parts.hour)}:${two(parts.minute)}` : '';
  let footer = delivery && delivery !== 'sent' ? `${time} · ${t(delivery)}` : time;
  if (entry.seq === null) footer = t(entry.status);

  return (
    <div data-testid="chat-message" data-mine={mine} className="grid gap-0.5">
      {author && <Text as="span" size="xs" weight="semibold" color="primary">{author}</Text>}
      <div className={`${bubbleClass(mine)} whitespace-pre-wrap`}>
        <Text size="sm" color="inherit" className={entry.text === null ? 'italic' : ''}>
          {entry.text ?? t('unavailable')}
        </Text>
      </div>
      <div className={`flex items-center gap-2 ${mine ? 'justify-self-end' : 'justify-self-start'}`}>
        <Text as="span" size="2xs" color="inherit" className={entry.seq === null && entry.status === 'failed' ? 'text-red-900' : 'text-[#404040]'}>
          {footer}
        </Text>
        {entry.seq === null && entry.status === 'failed' && (
          <Button variant="outline" size="xs" onClick={() => onRetry(entry.clientId)}>{t('retry')}</Button>
        )}
      </div>
    </div>
  );
}
