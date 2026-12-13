import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ArrowRight, Building2 } from 'lucide-react';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatStrip } from './chatStrip';

const CARD = 'rounded-2xl border border-neutral-200 bg-neutral-100 px-4 py-4 sm:px-6';
const SOFT = '!text-neutral-600'; // 7.8:1 on white; the atoms' `muted` is 1.96:1 here

function InfoCard({ value, hint }: { value: string; hint: string }) {
  return (
    <div className={`${CARD} flex flex-col gap-1 min-w-0`}>
      <Text size="lg" weight="semibold" className="!text-neutral-900">{value}</Text>
      <Text size="sm" className={SOFT}>{hint}</Text>
    </div>
  );
}

export function ChatEntry({ strip, onStart }: { strip: ChatStrip | null; onStart: () => void }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const about = [strip?.profession, strip?.zone].filter(Boolean).join(' · ');
  const description = strip?.description ?? null;
  const caseLabel = strip?.caseCode ? t('prescreening.chat.entry.caseLabel', { code: strip.caseCode }) : null;
  return (
    <div data-testid="chat-entry" className="mx-auto flex flex-col gap-5 w-full max-w-[640px]">
      <Text size="xs" weight="semibold" className="!tracking-[0.12em] !text-neutral-600">{t('prescreening.chat.entry.label')}</Text>
      <Heading level={1} weight="semibold" color="inherit" className="text-neutral-900 sm:!text-[32px] sm:!leading-tight">
        <Trans i18nKey="prescreening.chat.entry.title" components={{ accent: <span className="text-primary" /> }} />
      </Heading>
      <div className="self-start inline-flex items-center gap-2 rounded-pill border border-neutral-200 bg-neutral-100 px-4 py-2">
        <Building2 aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
        <Text size="sm" className={SOFT}>
          <Trans i18nKey="prescreening.chat.entry.applyChip" components={{ strong: <strong className="font-semibold text-neutral-900" /> }} />
        </Text>
      </div>
      <Text size="base" data-testid="chat-entry-invite" className={SOFT}>
        {caseLabel ? t('prescreening.chat.entry.invite', { caseLabel }) : t('prescreening.chat.entry.inviteNoCase')}
      </Text>
      <div className="grid grid-cols-2 gap-3 sm:gap-4">
        <InfoCard value={t('prescreening.chat.entry.duration')} hint={t('prescreening.chat.entry.durationHint')} />
        <InfoCard value={t('prescreening.chat.entry.channel')} hint={t('prescreening.chat.entry.channelHint')} />
      </div>
      <div data-testid="chat-entry-about" className="rounded-2xl border border-neutral-200 bg-white px-4 py-4 sm:px-6 flex flex-col gap-2">
        <Heading level={4} weight="semibold" color="inherit" className="text-neutral-900">{t('prescreening.chat.entry.about')}</Heading>
        {description ? (
          <>
            <Text
              id="chat-entry-description"
              data-testid="chat-entry-description"
              className={`${SOFT} break-words ${expanded ? 'whitespace-pre-line' : 'line-clamp-3'}`}
            >
              {description}
            </Text>
            <button
              type="button"
              data-testid="chat-entry-toggle"
              aria-expanded={expanded}
              aria-controls="chat-entry-description"
              onClick={() => setExpanded((v) => !v)}
              className="self-start font-lexend text-sm font-medium text-primary underline-offset-2 hover:underline"
            >
              {t(expanded ? 'prescreening.chat.entry.showLess' : 'prescreening.chat.entry.showMore')}
            </button>
          </>
        ) : (
          about && <Text className={SOFT}>{about}</Text>
        )}
      </div>
      <Button data-testid="chat-entry-start" fullWidth size="lg" onClick={onStart} className="gap-2">
        {t('prescreening.chat.entry.start')}
        <ArrowRight aria-hidden="true" className="h-5 w-5" />
      </Button>
    </div>
  );
}
