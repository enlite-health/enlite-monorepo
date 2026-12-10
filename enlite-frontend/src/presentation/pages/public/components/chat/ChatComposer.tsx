import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Textarea } from '@presentation/components/atoms/Textarea';

interface Props { submitting: boolean; onSend: (text: string) => Promise<boolean> }

export function ChatComposer({ submitting, onSend }: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const empty = text.trim() === '';

  // Cleared only after the service accepted it (RF-37): a failed send keeps what was typed.
  const send = async () => {
    if (empty || submitting) return;
    if (await onSend(text)) setText('');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div data-testid="chat-composer" className="flex items-end gap-2">
      <Textarea
        rows={2}
        className="flex-1"
        aria-label={t('prescreening.chat.composerPlaceholder')}
        placeholder={t('prescreening.chat.composerPlaceholder')}
        value={text}
        disabled={submitting}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button data-testid="chat-send" disabled={empty || submitting} isLoading={submitting} onClick={() => void send()}>
        {t('prescreening.chat.send')}
      </Button>
    </div>
  );
}
