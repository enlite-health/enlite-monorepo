import { Briefcase } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@presentation/components/atoms/Badge';
import { Text } from '@presentation/components/atoms/Text';

interface Props {
  /** "profession · case · zone", already built; null while loading. */
  strip: ReactNode;
  /** Already translated "Pregunta N de M", or null. */
  progress: string | null;
  typing: boolean;
  status: 'active' | 'done';
}

export function ChatContextBar({ strip, progress, typing, status }: Props) {
  const { t } = useTranslation();
  return (
    <div data-testid="chat-context-bar" className="flex min-h-[45px] shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-neutral-200 bg-white px-4 py-1 md:h-[45px] md:flex-nowrap md:py-0">
      <Briefcase aria-hidden="true" size={16} className="shrink-0 text-neutral-600" />
      {/* Below md the vacancy text takes its own line and wraps (RF-10: nothing cut); from md up it is one truncated line. */}
      <div className={`min-w-0 flex-1 ${strip ? 'min-w-[calc(100%-28px)] md:min-w-0' : ''}`}>
        {strip && <Text size="sm" color="inherit" className="!text-[12px] text-neutral-600 md:!text-[14px] md:truncate" data-testid="chat-job-strip">{strip}</Text>}
      </div>
      {typing
        ? <Text size="xs" color="inherit" className="shrink-0 text-neutral-600" data-testid="chat-typing">{t('prescreening.chat.typing')}</Text>
        : progress && <Text size="xs" color="inherit" className="shrink-0 text-neutral-600" data-testid="chat-progress">{progress}</Text>}
      <Badge tone={status === 'active' ? 'success' : 'brand'} className="ml-auto shrink-0 md:ml-0">{t(`prescreening.chat.status.${status}`)}</Badge>
    </div>
  );
}
