import { useTranslation } from 'react-i18next';
import { Badge } from '@presentation/components/atoms/Badge';
import { Button } from '@presentation/components/atoms/Button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@presentation/components/atoms/Table';
import { Text } from '@presentation/components/atoms/Text';
import { workerLabel } from '@presentation/components/features/admin/PatientDetail/workerLabel';
import { Card } from '@presentation/components/organisms/Card';
import { formatInstant } from '@presentation/utils/dateTimeFormat';
import { formatCaseNumber } from '@domain/value-objects/caseNumberFormat';
import type { PresenceDecision, PresenceReviewItem } from '@infrastructure/http/AdminPresenceReviewApiService';
import { DASH, shiftLabel } from './presenceReviewHelpers';

/** Motivos que o servidor ou o aparelho dão para uma entrada recusada, e os 4 que a cuidadora escolhe na exceção de lugar (§3.5). Fora destes: texto genérico, nunca o código cru. */
const KNOWN_REASONS = [
  'GPS_INDOOR', 'ADDRESS_WRONG', 'PATIENT_ELSEWHERE', 'OTHER',
  'OCCURRENCE_NOT_OWNED', 'UNKNOWN_OCCURRENCE', 'CLOCK_SUSPECT', 'MOCK_LOCATION', 'MOCK', 'OUT_OF_WINDOW', 'ALREADY_CLOSED',
  'CHECK_OUT_BEFORE_CHECK_IN', 'CHECK_IN_AFTER_CHECK_OUT', 'OUTSIDE', 'INCONCLUSIVE', 'NO_POSITION', 'ADDRESS_UNRELIABLE',
] as const;

interface Props {
  items: PresenceReviewItem[];
  ocupado: boolean;
  onDecidir: (item: PresenceReviewItem, decision: PresenceDecision) => void;
  /** Só com `presence_time:request` (a página decide): o ajuste nasce da linha, com os ids do próprio item. */
  onAjuste?: (item: PresenceReviewItem) => void;
}

// Tinta `primary` (#180149): 17,2:1 sobre branco; o cinza do cabeçalho do atom (gray-800) dá 4,7:1.
const CELL = 'align-top text-primary';

/**
 * A fila como tabela (§6): tipo · fecha y horario del turno · prestador · paciente (nº do caso) · motivo elegido · distancia y precisión · acción.
 * Aprobar/Rechazar SÓ na exceção de lugar; os outros 3 tipos só se conferem na validação mensal. O estado (pendente) é do attendance — esta tabela só desenha.
 */
export function PresenceReviewTable({ items, ocupado, onDecidir, onAjuste }: Props): JSX.Element {
  const { t } = useTranslation();

  const reasonLabel = (i: PresenceReviewItem): string => {
    if (i.reason) return (KNOWN_REASONS as readonly string[]).includes(i.reason) ? t(`admin.presenceReview.reasons.${i.reason}`) : t('admin.presenceReview.reasons.UNKNOWN');
    if (i.exceptionKind === 'PLACE_UNPROVEN') return t('admin.presenceReview.reasons.PLACE_UNPROVEN');
    return i.exceptionKind === 'GEO_SERVER_DISAGREES' ? t('admin.presenceReview.reasons.SERVER_DETECTED') : DASH;
  };

  const distanceLabel = (i: PresenceReviewItem): string => {
    if (i.distanceM === null && i.accuracyM === null) return DASH;
    return [
      i.distanceM !== null ? t('admin.presenceReview.distance', { meters: i.distanceM }) : null,
      i.accuracyM !== null ? t('admin.presenceReview.accuracy', { meters: i.accuracyM }) : null,
    ].filter(Boolean).join(' · ');
  };

  // A refused entry may have no shift at all: the moment it was recorded is the only date the coordinator has.
  const whenLabel = (i: PresenceReviewItem): string => {
    const when = i.onDate ? null : formatInstant(i.occurredAt, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    return when ? t('admin.presenceReview.noShiftRecordedAt', { when }) : shiftLabel(i);
  };

  return (
    <Card rounded="lg" className="overflow-hidden border border-gray-600 p-4 shadow-sm">
      <Table className="min-w-[56rem]" data-testid="presence-table">
        <TableHeader>
          {(['type', 'shift', 'worker', 'patient', 'reason', 'distance', 'action'] as const).map((c) => (
            <TableHead key={c} scope="col" className="whitespace-nowrap text-primary">{t(`admin.presenceReview.columns.${c}`)}</TableHead>
          ))}
        </TableHeader>
        <TableBody>
          {items.map((i) => {
            const caseLabel = formatCaseNumber(i.caseNumber);
            return (
              <TableRow key={`${i.kind}:${i.id}`} data-testid="presence-row" data-kind={i.kind} className="bg-white">
                <TableCell unwrapped className={CELL}>
                  <Badge tone={i.kind === 'EXCEPTION_PENDING' ? 'warning' : 'neutral'}>{t(`admin.presenceReview.kinds.${i.kind}`)}</Badge>
                </TableCell>
                <TableCell className={CELL}>{whenLabel(i)}</TableCell>
                <TableCell className={CELL}>{workerLabel(t, i.workerId, i.workerName)}</TableCell>
                <TableCell className={CELL}>{caseLabel ? t('admin.presenceReview.caseLabel', { number: caseLabel }) : DASH}</TableCell>
                <TableCell className={CELL}>{reasonLabel(i)}</TableCell>
                <TableCell className={CELL}>{distanceLabel(i)}</TableCell>
                <TableCell unwrapped className={CELL}>
                  <div className="flex flex-wrap gap-2">
                    {i.kind === 'EXCEPTION_PENDING' && (
                      <>
                        <Button variant="primary" size="sm" disabled={ocupado} data-testid="presence-approve" onClick={() => onDecidir(i, 'APPROVED')}>
                          {t('admin.presenceReview.actions.approve')}
                        </Button>
                        <Button variant="outline" size="sm" disabled={ocupado} data-testid="presence-reject" onClick={() => onDecidir(i, 'REFUSED')}>
                          {t('admin.presenceReview.actions.reject')}
                        </Button>
                      </>
                    )}
                    {onAjuste && i.slotId && i.onDate && (
                      <Button variant="outline" size="sm" disabled={ocupado} data-testid="presence-adjust" onClick={() => onAjuste(i)}>
                        {t('adminPresenceTime.actions.adjust')}
                      </Button>
                    )}
                    {onAjuste && !(i.slotId && i.onDate) && <Text as="span" size="sm" color="primary" data-testid="presence-no-slot">{t('adminPresenceTime.noSlot')}</Text>}
                    {!onAjuste && i.kind !== 'EXCEPTION_PENDING' && (
                      <span data-testid="presence-monthly-check"><Badge tone="brand">{t('admin.presenceReview.monthlyCheck')}</Badge></span>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Card>
  );
}
