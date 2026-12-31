/** One message. The text is a plain React text node: no HTML, markdown or automatic link. */
import { Check, CheckCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { PersonAvatar } from '@presentation/components/atoms/PersonAvatar';
import { Text } from '@presentation/components/atoms/Text';
import { getInstantParts } from '@presentation/utils/dateTimeFormat';
import type { ChatDelivery, ChatTimelineEntry } from '@domain/entities/Chat';

export interface BubbleAuthor {
  /** Engine account: keeps the avatar stable. */
  uid: string;
  /** First name, or the role label when there is no name. */
  label: string;
  isName: boolean;
  /** What the avatar initials come from. */
  avatarName: string;
}

interface Props {
  entry: ChatTimelineEntry;
  mine: boolean;
  /** Only on the first message of a sequence of someone else. */
  author: BubbleAuthor | null;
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
  const failed = entry.seq === null && entry.status === 'failed';
  const StateIcon = delivery === 'sent' ? Check : CheckCheck;

  return (
    <div data-testid="chat-message" data-mine={mine} className={`flex items-start gap-3 ${mine ? 'justify-end' : ''}`}>
      {!mine && (author ? (
        <PersonAvatar uid={author.uid} name={author.avatarName} size={28} colorClassName="bg-inbox-solid" className="self-end" />
      ) : (
        <span className="w-7 shrink-0" />
      ))}
      <div className={`flex min-w-0 max-w-[480px] flex-col gap-0.5 ${mine ? 'items-end' : 'items-start'}`}>
        {author && (
          <Text as="span" size="xs" color="inherit" className={`pl-3.5 !leading-[18px] text-inbox-muted ${author.isName ? 'capitalize' : ''}`}>
            {author.label}
          </Text>
        )}
        <div className={`flex max-w-full flex-wrap items-end gap-x-2 rounded-xl px-3.5 py-2.5 ${mine ? 'bg-inbox-solid text-white' : 'bg-inbox-soft text-inbox-ink'}`}>
          <Text size="sm" color="inherit" className={`min-w-0 whitespace-pre-wrap break-words !leading-5 ${entry.text === null ? 'italic' : ''}`}>
            {entry.text ?? t('unavailable')}
          </Text>
          {entry.seq !== null && (
            <span className={`ml-auto flex shrink-0 items-center gap-1 ${mine ? 'text-white' : 'text-inbox-muted'}`}>
              <Text as="span" size="xs" color="inherit">{time}</Text>
              {delivery && (
                <>
                  <StateIcon size={14} aria-hidden="true" />
                  {/* Only "read" is spelled out; the icon alone carries the others for sighted people. */}
                  <Text as="span" size="xs" color="inherit" className={delivery === 'read' ? '' : 'sr-only'}>{t(delivery)}</Text>
                </>
              )}
            </span>
          )}
        </div>
        {entry.seq === null && (
          <div className="flex items-center gap-2">
            <Text as="span" size="2xs" color="inherit" className={failed ? 'text-red-900' : 'text-inbox-muted'}>{t(entry.status)}</Text>
            {failed && <Button variant="outline" size="xs" onClick={() => onRetry(entry.clientId)}>{t('retry')}</Button>}
          </div>
        )}
      </div>
    </div>
  );
}
