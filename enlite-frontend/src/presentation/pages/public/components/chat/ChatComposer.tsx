import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Send } from 'lucide-react';
import { Textarea } from '@presentation/components/atoms/Textarea';

export const COMPOSER_BAR = 'border-t border-neutral-200 bg-white px-3 pt-2 md:px-[31px] pb-[max(0.5rem,env(safe-area-inset-bottom))]';

/** Privacy note: always on screen, inside the composer or alone when the session is closed. */
export function ChatComposerNote() {
  const { t } = useTranslation();
  return (
    <div className="mt-1 text-center font-lexend text-[10px] leading-[1.5] text-neutral-600" data-testid="chat-composer-note">
      {t('prescreening.chat.footer')}
    </div>
  );
}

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
    <div data-testid="chat-composer" className={COMPOSER_BAR}>
      <div className="flex items-end gap-2">
        <Textarea
          rows={1}
          className="flex-1 !h-[44px] !py-[10px] !rounded-[22px] !border !border-chat-ink !text-sm !text-chat-ink placeholder:!text-neutral-600"
          aria-label={t('prescreening.chat.composerPlaceholder')}
          placeholder={t('prescreening.chat.composerPlaceholder')}
          value={text}
          // readOnly, not disabled: a disabled field drops the focus (and closes the phone keyboard) on every send.
          readOnly={submitting}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          data-testid="chat-send"
          aria-label={t('prescreening.chat.send')}
          disabled={empty || submitting}
          onClick={() => void send()}
          className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-chat-ink text-white disabled:opacity-50"
        >
          <Send size={18} aria-hidden="true" />
        </button>
      </div>
      <ChatComposerNote />
    </div>
  );
}
