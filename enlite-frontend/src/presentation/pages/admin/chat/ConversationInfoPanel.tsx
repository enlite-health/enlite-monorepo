/** Side column of the open conversation: the team, the patient file and the members. */
import { FileText, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Heading } from '@presentation/components/atoms/Heading';
import { PersonAvatar } from '@presentation/components/atoms/PersonAvatar';
import { Text } from '@presentation/components/atoms/Text';
import type { ChatConversation } from '@domain/entities/Chat';
import type { Roster, RosterParticipant } from '@domain/repositories/ParticipantReader';
import { shiftParts } from '@domain/value-objects/chatNames';
import { caseTitle } from './caseTitle';
import { TeamAvatar } from './ConversationHeader';

interface Props {
  conversation: ChatConversation;
  caseNumber: number | null;
  patientName?: string;
  /** Absent = members by role label. */
  roster?: Roster;
  onClose: () => void;
}

export function ConversationInfoPanel({ conversation, caseNumber, patientName, roster, onClose }: Props): JSX.Element {
  const { t, i18n } = useTranslation();
  const weekdays = [0, 1, 2, 3, 4, 5, 6].map((day) => t(`admin.chat.info.weekdays.${day}`));
  const people: RosterParticipant[] =
    roster?.participants ?? conversation.participants.map((p) => ({ ...p, name: null, redacted: false, shifts: [] }));

  return (
    <aside
      data-testid="chat-info-panel"
      aria-label={t('admin.chat.info.title')}
      className="flex w-[360px] max-w-full shrink-0 flex-col gap-3 overflow-y-auto border-l border-inbox-line bg-white px-6 py-4"
    >
      <div className="flex items-center justify-between gap-2">
        <Heading level={3} size={4} className="!font-medium !leading-6 !text-inbox-ink">{t('admin.chat.info.title')}</Heading>
        <button
          type="button"
          aria-label={t('admin.chat.info.close')}
          onClick={onClose}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-inbox-muted hover:bg-inbox-soft"
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="flex flex-col items-center gap-1.5 text-center">
        <div className="flex flex-col items-center gap-1.5" data-clarity-mask="True">
          <TeamAvatar uid={conversation.id} size={48} caseNumber={caseNumber} patientName={patientName} />
          <Text weight="semibold" color="inherit" className={`!leading-5 text-inbox-ink ${patientName ? 'capitalize' : ''}`}>
            {caseTitle(t, caseNumber, patientName)}
          </Text>
          <Text size="xs" color="inherit" className="!leading-[18px] text-inbox-muted">{t('admin.chat.info.kind')}</Text>
        </div>
        {roster?.patientId && (
          <Link
            to={`/admin/patients/${roster.patientId}`}
            className="flex items-center gap-2 rounded-full border border-[#a6b8f2] bg-white px-2.5 py-1.5 text-inbox-brand hover:bg-inbox-soft"
          >
            <FileText size={16} aria-hidden="true" />
            <Text as="span" weight="bold" color="inherit" className="!leading-5">{t('admin.chat.info.patientFile')}</Text>
          </Link>
        )}
      </div>
      <Text weight="semibold" color="inherit" className="text-inbox-ink">
        {t('admin.chat.info.members', { count: people.length })}
      </Text>
      <ul className="flex flex-col gap-3" data-clarity-mask="True">
        {people.map((p, index) => {
          const role = t(`admin.chat.conversation.roles.${p.role}`);
          const name = p.name?.trim();
          const detail = [
            (name || role) !== role && role,
            ...p.shifts.map((shift) => t('admin.chat.info.shift', shiftParts(shift, weekdays, i18n.language))),
          ].filter(Boolean).join(' · ');
          return (
            <li key={p.account ?? index} className="flex items-center gap-2.5">
              <PersonAvatar uid={p.account ?? role} name={name || role} colorClassName="bg-inbox-tint" textClassName="text-inbox-brand" />
              <div className="min-w-0">
                <Text weight="semibold" color="inherit" className="!leading-5 text-inbox-ink">
                  <span className={name ? 'capitalize' : undefined}>{name || role}</span>
                  {p.account === conversation.myAccount && (
                    <span className="ml-1 font-normal text-inbox-muted">{t('admin.chat.info.you')}</span>
                  )}
                </Text>
                {detail && <Text size="xs" color="inherit" className="!leading-[18px] text-inbox-muted">{detail}</Text>}
              </div>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
