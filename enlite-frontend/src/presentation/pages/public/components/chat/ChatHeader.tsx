import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';
import { Logo } from '@presentation/components/shared/Logo';
import { LuzAvatar } from './LuzAvatar';

interface Props {
  onBack: () => void;
}

export function ChatHeader({ onBack }: Props) {
  const { t } = useTranslation();
  return (
    <header data-testid="chat-header" className="flex h-[59px] shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-4">
      <button type="button" aria-label={t('prescreening.chat.back')} onClick={onBack} className="flex h-8 w-8 items-center justify-center rounded-full text-primary">
        <ArrowLeft aria-hidden="true" size={20} />
      </button>
      {/* LuzAvatar is 40px; the reference circle is 38px. */}
      <div className="h-[38px] w-[38px] shrink-0 [&>*]:!h-full [&>*]:!w-full">
        <LuzAvatar />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <Text weight="semibold" color="primary">{t('prescreening.chat.luzName')}</Text>
        <div className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-green-600" />
          <Text size="xs" color="inherit" className="text-neutral-600">{t('prescreening.chat.luzRole')}</Text>
        </div>
      </div>
      <Logo className="h-6 w-20 shrink-0" />
    </header>
  );
}
