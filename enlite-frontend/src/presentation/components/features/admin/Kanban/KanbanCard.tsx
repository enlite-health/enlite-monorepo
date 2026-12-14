import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';
import { Hand, MapPin, Phone, Star } from 'lucide-react';
import { formatPhoneDisplay } from '@presentation/utils/recruitmentHelpers';
import { KanbanCardNotesButton } from './KanbanCardNotesButton';
import { KanbanCardGrades } from './KanbanCardGrades';
import { MoveToMenu } from './MoveToMenu';
import { convocationLabel } from '@presentation/components/features/admin/VacancyDetail/Enquadre/enquadreEventTime';
import { KanbanCardStageMessage } from './KanbanCardStageMessage';
import { KanbanCardBlocked, type PromoteStatus } from './KanbanCardBlocked';
import { KanbanCardResend, type ResendStatus } from './KanbanCardResend';
import { KanbanCardPresentationInvite, type PresentationInviteState } from './KanbanCardPresentationInvite';
import { formatInstant, formatCalendarDate, formatClockTime } from '@presentation/utils/dateTimeFormat';

interface KanbanCardProps {
  id: string;
  workerId: string | null;
  workerName: string | null;
  workerPhone: string | null;
  occupation: string | null;
  workZone: string | null;
  matchScore: number | null;
  talentumStatus: string | null;
  rejectionReasonCategory: string | null;
  interviewDate: string | null;
  interviewTime: string | null;
  stage: string;
  /** F7.b: interview_response from WJA — 'awaiting_reschedule' triggers the reschedule badge */
  interviewResponse?: string | null;
  /** F7.b: meet link assigned to the WJA — null means no slot assigned yet */
  meetLink?: string | null;
  acquisitionChannel?: string | null;
  internalStage?: string | null;
  /** INICIADO column: true when worker was blocked by the postulation gate */
  isBlocked?: boolean;
  /**
   * Estado AO VIVO do gate, recalculado na leitura (D300):
   * worker_not_found | registration_incomplete | worker_disabled | eligible.
   * `eligible` = a pessoa passaria agora; o card só continua aqui porque a
   * promoção automática depende de um evento que já passou.
   */
  blockedReason?: string;
  /** Campos a completar — só preenchidos quando o motivo vivo é registro incompleto. */
  missingFields?: string[];
  /** How many times this worker attempted to apply */
  attemptCount?: number;
  /** Blocked card "rechazado" (soft-dismiss) — aparece em RECHAZADOS com botão de voltar. */
  isDismissed?: boolean;
  /** Promove um card `eligible` a candidatura real. Ausente = sem botão. */
  onPromote?: () => void;
  promoteStatus?: PromoteStatus;
  /** Motivo localizado quando a promoção é recusada (409) ou falha. */
  promoteMessage?: string | null;
  onReject?: () => void;
  /** "Voltar a bloqueados": desfaz o rechazo de um card bloqueado (só para isDismissed). */
  onUndismiss?: () => void;
  /** Move o card para outro stage via menu de clique (alternativa ao arrasto).
   *  Só é passado para cards movíveis (com encuadre) — orphans/BLOQUEADO ficam sem. */
  onMoveTo?: (targetStage: string) => void;
  /** Destinos do "Mover a…" (ids de coluna). Ausente = os do funil da vaga. */
  moveTargets?: readonly string[];
  /** Opens the contact-notes modal for the VACANCY — same thread on every card, including BLOQUEADO. */
  onOpenNotes?: () => void;
  /** Botão de comentários só com o ícone, na linha da tag (kanban do evento de enquadre). Ausente = botão largo do funil. */
  compactNotes?: boolean;
  /** ISO do último envio de WhatsApp a esta candidatura (manual ou em lote); null = nunca. */
  lastMessagedAt?: string | null;
  /** PEND-14/DEC-12: último template enfileirado por ETAPA (mover a tarjeta) — o painel mostra o último envio por pessoa. */
  lastStageMessage?: { stage: string; templateSlug: string | null; at: string } | null;
  /**
   * "Reenviar" (REQ-08, planning 26/08): redispara a mensagem da etapa para
   * ESTA pessoa com um clique — antes as recrutadoras arrastavam a tarjeta ida e
   * volta. Só é passado para cards com worker e encuadre.
   */
  onResend?: () => void;
  resendStatus?: ResendStatus;
  /** Motivo localizado quando o backend recusa (422) ou falha. */
  resendMessage?: string | null;
  /** D200.1: o backend já sabe que o reenvio seria recusado (janela) — botão nasce desabilitado com o porquê, sem 422. */
  resendBlockedReason?: { code: string; until: string } | null;
  /** REQ-09: "Invitar a reunión de presentación" — um clique, a Luz conduz a resposta. Ausente = sem botão. */
  presentationInvite?: { onInvite: () => void; state?: PresentationInviteState; lastInvitedAt?: string | null };
  /** Number of contact notes registered for the vacancy — same count on every card, shown on the notes button. */
  contactNotesCount?: number;
  /**
   * ISO de quando o PRÓPRIO prestador entrou nesta vaga pelo link público —
   * levantou a mão sozinho, é lead quente. null/undefined = não sabemos
   * (a autoria só é gravada desde 06/08): ausência NÃO significa desinteresse.
   */
  selfAppliedAt?: string | null;
  /** Evento de enquadre para o qual o prestador foi convocado (spec 052): vira a etiqueta "Convocado · dd/mm hh:mm". */
  convocation?: { startsAt: string; workerResponse?: 'confirmed' | 'declined' | null } | null;
  /** Spec 052: enquadre em que foi marcado. Só aparece em SELECTED e QUICK_RESPONSE_TEAM; nos outros estágios é ignorada. */
  enquadreOrigin?: { eventCode: string } | null;
  /** Spec 116 D-17: vaga do funil; com workerId habilita o botão "Notas por pregunta". Ausente = sem botão. */
  vacancyId?: string;
}

const ACQUISITION_CHANNEL_STYLE: Record<string, { bg: string; text: string }> = {
  facebook: { bg: 'bg-blue-100', text: 'text-blue-700' },
  instagram: { bg: 'bg-pink-100', text: 'text-pink-700' },
  whatsapp: { bg: 'bg-green-100', text: 'text-green-700' },
  linkedin: { bg: 'bg-sky-100', text: 'text-sky-700' },
  site: { bg: 'bg-slate-200', text: 'text-slate-700' },
};

const TALENTUM_STATUS_STYLE: Record<string, { bg: string; text: string }> = {
  INITIATED: { bg: 'bg-slate-100', text: 'text-slate-600' },
  PRE_SCREENING: { bg: 'bg-indigo-50', text: 'text-indigo-700' },
  IN_PROGRESS: { bg: 'bg-amber-50', text: 'text-amber-700' },
  COMPLETED: { bg: 'bg-blue-50', text: 'text-blue-700' },
  PENDING: { bg: 'bg-violet-50', text: 'text-violet-700' },
  QUALIFIED: { bg: 'bg-green-50', text: 'text-green-700' },
  IN_DOUBT: { bg: 'bg-orange-50', text: 'text-orange-700' },
  NOT_QUALIFIED: { bg: 'bg-red-50', text: 'text-red-600' },
};

/** Estágio → chave da etiqueta do enquadre de origem. Só estes dois estágios a mostram. */
const ORIGIN_KEY: Record<string, string | undefined> = { SELECTED: 'originSelected', QUICK_RESPONSE_TEAM: 'originQuickResponse' };

const COMPLETADO_BADGE_STYLE: Record<string, string> = {
  QUALIFIED: 'bg-green-50 text-green-700',
  IN_DOUBT: 'bg-orange-50 text-orange-700',
  COMPLETED: 'bg-blue-50 text-blue-700',
};

function completadoBadgeStyle(internalStage: string): string {
  return COMPLETADO_BADGE_STYLE[internalStage] ?? '';
}


export function KanbanCard({
  id,
  workerId,
  workerName,
  workerPhone,
  occupation,
  workZone,
  matchScore,
  talentumStatus,
  rejectionReasonCategory,
  interviewDate,
  interviewTime,
  stage,
  interviewResponse,
  meetLink,
  acquisitionChannel,
  internalStage,
  isBlocked,
  blockedReason,
  missingFields,
  attemptCount,
  isDismissed,
  onPromote,
  promoteStatus,
  promoteMessage,
  onReject,
  onUndismiss,
  onMoveTo,
  moveTargets,
  convocation,
  enquadreOrigin,
  onOpenNotes,
  compactNotes = false,
  contactNotesCount = 0,
  selfAppliedAt,
  lastMessagedAt,
  lastStageMessage,
  onResend,
  resendStatus = 'idle',
  resendMessage,
  resendBlockedReason,
  presentationInvite,
  vacancyId,
}: KanbanCardProps) {
  const { t } = useTranslation();
  const talentumStyle = talentumStatus ? TALENTUM_STATUS_STYLE[talentumStatus] : null;
  const formattedPhone = formatPhoneDisplay(workerPhone);
  // BLOQUEADO (worker_not_found): o nome não pôde ser decriptado — usar um
  // label curto e específico em vez do fallback genérico "Sin nombre".
  const nameLabel =
    workerName ??
    (isBlocked ? t('admin.kanban.blockedNoName') : t('admin.kanban.noName'));

  // O nome abre o perfil em NOVA ABA (pedido do Javier, planning 26/08): link real
  // (funciona com clique do meio / ctrl+clique) e o Kanban fica intacto atrás.
  // stopPropagation evita que o clique dispare o drag do card.
  const stopPropagation = (e: React.MouseEvent) => e.stopPropagation();

  // M5/E5: bloqueado de verdade (não elegível, não dispensado) ganha borda vermelha.
  const showBlockedBorder = !!isBlocked && blockedReason !== 'eligible' && !isDismissed;

  return (
    <div
      data-testid={`kanban-card-${id}`}
      data-stage={stage}
      className={`bg-white rounded-xl border ${showBlockedBorder ? 'border-red-500' : 'border-slate-200'} p-3 shadow-sm hover:shadow-md transition-shadow cursor-grab active:cursor-grabbing`}
    >
      <div className="flex items-start justify-between gap-2">
        {workerId ? (
          <a
            href={`/admin/workers/${workerId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-left truncate"
            onClick={stopPropagation}
          >
            <Text as="span" size="sm" weight="semibold" className="text-[#180149] truncate hover:underline">
              {nameLabel}
            </Text>
          </a>
        ) : (
          <Text as="span" size="sm" weight="semibold" className="text-[#180149] truncate">
            {nameLabel}
          </Text>
        )}
        {matchScore !== null && (
          <div className="flex items-center gap-0.5 shrink-0">
            <Star className="w-3 h-3 text-yellow-500 fill-yellow-500" />
            <span className="text-xs font-medium text-slate-600">{matchScore}</span>
          </div>
        )}
      </div>

      {compactNotes && onOpenNotes ? (
        <div className="flex items-center mt-1">
          {occupation && (
            <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-50 text-purple-700">
              {occupation}
            </span>
          )}
          <KanbanCardNotesButton compact onOpen={onOpenNotes} count={contactNotesCount} />
        </div>
      ) : (
        occupation && (
          <span className="inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-50 text-purple-700">
            {occupation}
          </span>
        )
      )}

      {/* "Se postuló sola": a pessoa clicou no link da vaga por conta própria.
          Sem este selo o card é idêntico a um convite frio que ninguém pediu —
          foi assim que a Carina ficou 3 semanas esperando em 14 vagas. */}
      {selfAppliedAt && (
        <span
          data-testid="self-applied-badge"
          title={t('admin.kanban.selfAppliedTitle', {
            date: formatInstant(selfAppliedAt, {}) ?? '',
          })}
          className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800"
        >
          <Hand className="w-3 h-3" />
          {t('admin.kanban.selfApplied')}
        </span>
      )}

      {acquisitionChannel && ACQUISITION_CHANNEL_STYLE[acquisitionChannel] && (
        <span
          data-testid="acquisition-channel-badge"
          className={`inline-block mt-1 ml-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${ACQUISITION_CHANNEL_STYLE[acquisitionChannel].bg} ${ACQUISITION_CHANNEL_STYLE[acquisitionChannel].text}`}
        >
          {t(`admin.kanban.acquisitionChannel.${acquisitionChannel}`)}
        </span>
      )}

      {talentumStyle && (
        <span data-testid="talentum-badge" className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${talentumStyle.bg} ${talentumStyle.text}`}>
          {t(`admin.kanban.talentumStatus.${talentumStatus}`)}
        </span>
      )}

      {(stage === 'COMPLETED' || stage === 'BLOQUEADO') && internalStage && completadoBadgeStyle(internalStage) && (
        <span
          data-testid="completado-badge"
          className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${completadoBadgeStyle(internalStage)}`}
        >
          {t(`admin.kanban.completadoBadge.${internalStage}`)}
        </span>
      )}

      <div className="mt-2 flex flex-col gap-1">
        {formattedPhone && (
          <div className="flex items-center gap-1 text-slate-500">
            <Phone className="w-3 h-3" />
            <span className="text-xs">{formattedPhone}</span>
          </div>
        )}
        {workZone && (
          <div className="flex items-center gap-1 text-slate-500">
            <MapPin className="w-3 h-3" />
            <span className="text-xs">{workZone}</span>
          </div>
        )}
        {interviewDate && (
          <span className="text-[10px] text-slate-400">
            {formatCalendarDate(interviewDate, {})}
            {interviewTime ? ` ${formatClockTime(interviewTime)}` : ''}
          </span>
        )}
      </div>

      {/* F7.b: REPROGRAM substituído por (interviewResponse='awaiting_reschedule' && meetLink === null) */}
      {interviewResponse === 'awaiting_reschedule' && !meetLink && (
        <div className="mt-2">
          <span data-testid="reprogram-badge" className="inline-block px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-amber-50 text-amber-700">
            {t('admin.kanban.reprogramBadge')}
          </span>
        </div>
      )}

      {convocation && (
        <div className="mt-2">
          <span data-testid="convocation-badge" className="inline-block px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-blue-50 text-blue-700">
            {t('admin.vacancyDetail.enquadre.kanban.convoked', { date: convocationLabel(convocation.startsAt) })}
          </span>
          {convocation.workerResponse && (
            <span
              data-testid="worker-response-badge"
              className={`ml-1 inline-block px-1.5 py-0.5 rounded-full text-[10px] font-medium ${convocation.workerResponse === 'confirmed' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}
            >
              {t(`admin.vacancyDetail.enquadre.kanban.workerResponse.${convocation.workerResponse}`)}
            </span>
          )}
        </div>
      )}

      {enquadreOrigin && ORIGIN_KEY[stage] && (
        <div className="mt-2">
          <span data-testid="enquadre-origin-badge" className="inline-block px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-blue-50 text-blue-700">
            {t(`admin.vacancyDetail.enquadre.kanban.${ORIGIN_KEY[stage]}`, { code: enquadreOrigin.eventCode })}
          </span>
        </div>
      )}

      {rejectionReasonCategory && (
        <div className="mt-2">
          <span data-testid="rejection-badge" className="inline-block px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-red-50 text-red-600">
            {t(`admin.kanban.rejectionLabels.${rejectionReasonCategory}`, rejectionReasonCategory)}
          </span>
        </div>
      )}

      {/* Bloqueados por não apto (não é tentativa negada): mesmo bloco, para a operadora ver o que falta. */}
      {(isBlocked || (stage === 'BLOQUEADO' && !!missingFields?.length)) && (
        <KanbanCardBlocked
          showBadge={!!isBlocked}
          blockedReason={blockedReason}
          missingFields={missingFields}
          attemptCount={attemptCount}
          onPromote={onPromote}
          promoteStatus={promoteStatus}
          promoteMessage={promoteMessage}
        />
      )}

      {onOpenNotes && !compactNotes && <KanbanCardNotesButton onOpen={onOpenNotes} count={contactNotesCount} />}

      {vacancyId && workerId && <KanbanCardGrades vacancyId={vacancyId} workerId={workerId} />}

      <KanbanCardStageMessage lastStageMessage={lastStageMessage} />
      {presentationInvite && <KanbanCardPresentationInvite onInvite={presentationInvite.onInvite} state={presentationInvite.state} lastInvitedAt={presentationInvite.lastInvitedAt} />}
      {onResend && (
        <KanbanCardResend onResend={onResend} status={resendStatus} message={resendMessage} blockedReason={resendBlockedReason} lastMessagedAt={lastMessagedAt} />
      )}

      {onMoveTo && <MoveToMenu currentStage={stage} onMove={onMoveTo} targets={moveTargets} />}

      {onReject && stage !== 'REJECTED' && (
        <button
          data-testid="reject-button"
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onReject();
          }}
          className="mt-2 w-full text-left px-2 py-1 rounded-lg text-[10px] font-medium text-red-500 hover:bg-red-50 hover:text-red-700 transition-colors border border-transparent hover:border-red-100"
        >
          {t('admin.kanban.rejectButton')}
        </button>
      )}

      {isDismissed && onUndismiss && (
        <button
          data-testid="undismiss-button"
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onUndismiss();
          }}
          className="mt-2 w-full text-left px-2 py-1 rounded-lg text-[10px] font-medium text-slate-500 hover:bg-slate-100 hover:text-primary transition-colors border border-transparent hover:border-slate-200"
        >
          {t('admin.kanban.undismissButton')}
        </button>
      )}
    </div>
  );
}
