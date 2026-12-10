import { Text } from '@presentation/components/atoms/Text';
import type { ChatItem } from './chatTimeline';

const STYLE: Record<ChatItem['kind'], string> = {
  luz: 'self-start bg-white border border-[#eceff1]',
  answer: 'self-end bg-primary',
  deviation: 'self-end bg-gray-100 border border-[#eceff1]',
};

export function ChatBubble({ kind, text }: { kind: ChatItem['kind']; text: string }) {
  return (
    <div data-testid="chat-bubble" data-kind={kind} className={`max-w-[80%] rounded-2xl px-4 py-2 whitespace-pre-wrap ${STYLE[kind]}`}>
      <Text as="span" color={kind === 'answer' ? 'white' : 'secondary'}>{text}</Text>
    </div>
  );
}
