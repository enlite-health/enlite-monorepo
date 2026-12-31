/** Top of the open conversation: team, channel and who is in it. */
import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { PersonAvatar } from '@presentation/components/atoms/PersonAvatar';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatConversation } from '@domain/entities/Chat';
import type { Roster } from '@domain/repositories/ParticipantReader';
import { roleCounts } from '@domain/value-objects/chatInbox';
import { firstNameOf, teamAvatarInitials } from '@domain/value-objects/chatNames';
import { caseTitle } from './caseTitle';

interface TeamProps {
  caseNumber: number | null;
  /** Absent = no name that may be shown. */
  patientName?: string;
}

export function TeamAvatar({ uid, size, caseNumber, patientName }: TeamProps & { uid: string; size: number }): JSX.Element {
  return (
    <PersonAvatar
      uid={uid} size={size} name={patientName ?? ''} initials={teamAvatarInitials(patientName ?? null, caseNumber)}
      colorClassName="bg-inbox-tint" textClassName="text-inbox-brand"
    />
  );
}

interface Props extends TeamProps {
  conversation: ChatConversation;
  /** Absent = people are only counted by role. */
  roster?: Roster;
  infoOpen: boolean;
  onToggleInfo: () => void;
  onBack: () => void;
}

export function ConversationHeader({ conversation, caseNumber, patientName, roster, infoOpen, onToggleInfo, onBack }: Props): JSX.Element {
  const { t, i18n } = useTranslation();

  const others = (): { text: string; isName?: boolean }[] => {
    if (roster) {
      return roster.participants
        .filter((p) => p.account !== conversation.myAccount)
        .map((p) => {
          const name = firstNameOf(p.name);
          return { text: name ?? t(`admin.chat.conversation.roles.${p.role}`), isName: name !== null };
        });
    }
    const { member, staff, agent, bot } = roleCounts(conversation);
    return [
      member > 0 && t('admin.chat.header.providers', { count: member }),
      staff + agent > 0 && t('admin.chat.header.staff', { count: staff + agent }),
      bot > 0 && t('admin.chat.header.bot'),
    ].flatMap((text) => (text ? [{ text }] : []));
  };
  const people = [...others(), { text: t('admin.chat.header.you') }];
  let index = 0;
  const subtitle = new Intl.ListFormat(i18n.language)
    .formatToParts(people.map((p) => p.text))
    .map((part, key) =>
      part.type === 'element'
        ? <span key={key} className={people[index++].isName ? 'capitalize' : undefined}>{part.value}</span>
        : part.value,
    );

  return (
    <header data-testid="chat-header" className="flex items-center gap-3 border-b border-inbox-line bg-white px-6 py-3">
      <Button variant="ghost" size="xs" className="lg:hidden" onClick={onBack}>{t('admin.chat.conversation.back')}</Button>
      <div className="flex min-w-0 flex-1 items-center gap-3" data-clarity-mask="True">
        <TeamAvatar uid={conversation.id} size={40} caseNumber={caseNumber} patientName={patientName} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {/* Names may be stored in lower case. */}
            <Heading level={2} size={4} className={`truncate !text-[14px] !font-semibold !leading-5 !text-inbox-ink ${patientName ? 'capitalize' : ''}`}>
              {caseTitle(t, caseNumber, patientName)}
            </Heading>
            <span data-testid="chat-header-channel" className="shrink-0 rounded-xl border border-inbox-line px-1.5 py-0.5 text-inbox-muted">
              <Text as="span" size="xs" color="inherit" className="block !leading-[18px]">{t('admin.chat.channelApp')}</Text>
            </span>
          </div>
          <Text size="xs" color="inherit" data-testid="chat-header-subtitle" className="truncate !leading-[18px] text-inbox-muted">
            {/* With the panel open the names are listed there: the design (199:58474) only counts them here. */}
            {infoOpen ? t('admin.chat.header.members', { count: roster?.participants.length ?? conversation.participants.length }) : subtitle}
          </Text>
        </div>
      </div>
      <button
        type="button"
        data-testid="chat-info-button"
        aria-expanded={infoOpen}
        aria-label={t('admin.chat.info.open')}
        onClick={onToggleInfo}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-inbox-brand hover:bg-inbox-soft"
      >
        <Info size={20} aria-hidden="true" />
      </button>
    </header>
  );
}
