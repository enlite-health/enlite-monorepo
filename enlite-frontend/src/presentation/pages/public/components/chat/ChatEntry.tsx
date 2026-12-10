import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatStrip } from './chatStrip';

export function ChatEntry({ strip, onStart }: { strip: ChatStrip | null; onStart: () => void }) {
  const { t } = useTranslation();
  const about = [strip?.profession, strip?.zone].filter(Boolean).join(' · ');
  return (
    <div data-testid="chat-entry" className="flex flex-col gap-4 max-w-[640px]">
      <Heading level={1} weight="semibold" color="primary">{t('prescreening.chat.entry.title')}</Heading>
      <Text color="muted">{t('prescreening.chat.entry.duration')}</Text>
      <Heading level={3}>{t('prescreening.chat.entry.about')}</Heading>
      {about && <Text>{about}</Text>}
      <div><Button data-testid="chat-entry-start" onClick={onStart}>{t('prescreening.chat.entry.start')}</Button></div>
    </div>
  );
}
