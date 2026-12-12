import { Briefcase } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@presentation/components/atoms/Badge';
import { Text } from '@presentation/components/atoms/Text';

interface Props {
  /** "profession · zone", already built; null while loading. */
  strip: string | null;
  /** Already translated "Pregunta N de M", or null. */
  progress: string | null;
  typing: boolean;
  status: 'active' | 'done';
}

export function ChatContextBar({ strip, progress, typing, status }: Props) {
  const { t } = useTranslation();
  return (
    <div data-testid="chat-context-bar" className="flex h-[45px] shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-4">
      <Briefcase aria-hidden="true" size={16} className="shrink-0 text-neutral-600" />
      <div className="min-w-0 flex-1">
        {strip && <Text size="sm" color="inherit" className="truncate text-neutral-600" data-testid="chat-job-strip">{strip}</Text>}
      </div>
      {typing
        ? <Text size="xs" color="inherit" className="shrink-0 text-neutral-600" data-testid="chat-typing">{t('prescreening.chat.typing')}</Text>
        : progress && <Text size="xs" color="inherit" className="shrink-0 text-neutral-600" data-testid="chat-progress">{progress}</Text>}
      <Badge tone={status === 'active' ? 'success' : 'brand'} className="shrink-0">{t(`prescreening.chat.status.${status}`)}</Badge>
    </div>
  );
}
