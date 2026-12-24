/**
 * `/admin/turnos/pedidos` (spec 133, B2): coordination reads and answers the caregivers' shift change requests. Behind the cell
 * `patient_itinerary:update`, which gives both answers. The reasons are a closed list: she cannot write an explanation, and nothing here suggests she did.
 */
import { useTranslation } from 'react-i18next';
import { Badge } from '@presentation/components/atoms/Badge';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Heading } from '@presentation/components/atoms/Heading';
import { PageContainer } from '@presentation/components/atoms/PageContainer';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@presentation/components/atoms/Table';
import { Text } from '@presentation/components/atoms/Text';
import { FormField } from '@presentation/components/molecules/FormField';
import { InlineLoadingState } from '@presentation/components/molecules/InlineLoadingState/InlineLoadingState';
import { Card } from '@presentation/components/organisms/Card';
import { useCellAccess, useHasCell } from '@presentation/hooks/useCellAccess';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import { formatCaseNumber } from '@domain/value-objects/caseNumberFormat';
import { SHIFT_CHANGE_FILTERS, type ShiftChangeQueueItem } from '@infrastructure/http/AdminShiftChangeRequestsApiService';
import { DASH, shiftLabel } from '../presence-review/presenceReviewHelpers';
import { ReleaseShiftDialog } from './ReleaseShiftDialog';
import { useShiftChangeRequests } from './useShiftChangeRequests';

// Ink with contrast >= 7:1 on white; the gray of the atoms gives 4.7:1.
const CELL = 'align-top text-primary';
const ERROR = 'text-red-900';

const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function ShiftChangeRequestsPage(): JSX.Element {
  const { t: translate } = useTranslation();
  const t = (key: string, vars?: Record<string, unknown>): string => translate(`admin.shiftChangeRequests.${key}`, vars);
  const access = useCellAccess('patient_itinerary');
  const hasCell = useHasCell('patient_itinerary', 'update');
  const enforcement = useAdminAuthStore((s) => s.authz?.enforcement);
  // With the front engine off, the API decides: its 403 gives the same "Sin acceso".
  const noAccess = access.status === 'ready' && enforcement === 'on' && !hasCell;
  const queue = useShiftChangeRequests(access.status === 'ready' && !noAccess);
  const { items, countries, status, notice, releasing, busy } = queue;

  if (access.status === 'idle' || access.status === 'loading') {
    return <PageContainer><InlineLoadingState label={t('loading')} /></PageContainer>;
  }
  if (access.status === 'error') {
    return <PageContainer><Text role="alert" size="sm" weight="medium" color="inherit" className={ERROR}>{t('authzError')}</Text></PageContainer>;
  }
  if (noAccess || status === 'forbidden') {
    return (
      <PageContainer>
        <div data-testid="shift-change-no-access" role="alert" className="space-y-1">
          <Heading level={1}>{t('noAccess.title')}</Heading>
          <Text size="sm" color="primary">{t('noAccess.message')}</Text>
        </div>
      </PageContainer>
    );
  }

  const situation = (i: ShiftChangeQueueItem): JSX.Element => (
    <>
      <Badge tone={i.status === 'LAPSED' ? 'warning' : 'neutral'}>{t(i.lapsedCause ? `lapsedCauses.${i.lapsedCause}` : `decisions.${i.status}`)}</Badge>
      {i.decidedAt && <Text size="xs" color="primary" className="mt-1">{dateTime(i.decidedAt)}</Text>}
    </>
  );

  return (
    <PageContainer>
      <div data-testid="shift-change-page" className="space-y-4">
        <div>
          <Heading level={1}>{t('title')}</Heading>
          <Text size="sm" color="primary">{t('subtitle')}</Text>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div role="group" aria-label={t('filters.label')} className="flex flex-wrap gap-2">
            {SHIFT_CHANGE_FILTERS.map((f) => (
              <Button key={f} variant={queue.filter === f ? 'primary' : 'outline'} size="dense" aria-pressed={queue.filter === f} data-testid={`shift-change-filter-${f}`} onClick={() => queue.setFilter(f)}>
                {t(`filters.${f}`)}
              </Button>
            ))}
          </div>
          {countries.length > 1 && (
            <FormField label={t('filters.country')} labelSize="compact" htmlFor="shift-change-filter-country" className="w-full sm:w-64">
              <Combobox
                inputSize="compact"
                valueClassName="text-primary"
                id="shift-change-filter-country"
                data-testid="shift-change-filter-country"
                options={countries.map((c) => ({ value: c, label: c }))}
                value={queue.country || countries[0]}
                onChange={queue.setCountry}
              />
            </FormField>
          )}
        </div>

        {notice && (
          <Text role={notice.tone} data-testid="shift-change-notice" size="sm" weight="medium" color="inherit" className={notice.tone === 'alert' ? ERROR : 'text-primary'}>
            {t(notice.key)}
          </Text>
        )}
        {status === 'loading' && <InlineLoadingState label={t('loading')} />}
        {status === 'error' && <Text role="alert" data-testid="shift-change-load-error" size="sm" weight="medium" color="inherit" className={ERROR}>{t('errors.load')}</Text>}
        {status === 'ready' && items.length === 0 && queue.nextCursor === null && <Text data-testid="shift-change-empty" size="sm" color="primary">{t('empty')}</Text>}

        {items.length > 0 && (
          <Card rounded="lg" className="overflow-hidden border border-gray-600 p-4 shadow-sm">
            <Table className="min-w-[56rem]" data-testid="shift-change-table">
              <TableHeader>
                {(['worker', 'case', 'shift', 'kind', 'receivedAt', queue.filter === 'open' ? 'action' : 'situation'] as const).map((c) => (
                  <TableHead key={c} scope="col" className="whitespace-nowrap text-primary">{t(`columns.${c}`)}</TableHead>
                ))}
              </TableHeader>
              <TableBody>
                {items.map((i) => {
                  const caseLabel = formatCaseNumber(i.caseNumber);
                  return (
                    <TableRow key={i.id} data-testid="shift-change-row" data-request-id={i.id} className="bg-white">
                      <TableCell className={CELL} data-clarity-mask="True">{i.workerName ?? DASH}</TableCell>
                      <TableCell className={CELL} data-clarity-mask="True">{caseLabel ? t('caseLabel', { number: caseLabel }) : DASH}</TableCell>
                      <TableCell className={CELL} data-clarity-mask="True">{shiftLabel(i)}</TableCell>
                      <TableCell className={CELL}>{t(`kinds.${i.kind}`)}</TableCell>
                      <TableCell className={CELL}>{dateTime(i.receivedAt)}</TableCell>
                      <TableCell unwrapped className={CELL}>
                        {i.status === 'OPEN' ? (
                          <div className="flex flex-wrap gap-2">
                            <Button variant="outline" size="sm" disabled={busy} data-testid="shift-change-decline" onClick={() => void queue.decline(i.id)}>{t('actions.decline')}</Button>
                            <Button variant="primary" size="sm" disabled={busy} data-testid="shift-change-release" onClick={() => queue.startRelease(i)}>{t('actions.release')}</Button>
                          </div>
                        ) : situation(i)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}
        {queue.nextCursor && (
          <Button variant="outline" size="dense" data-testid="shift-change-load-more" disabled={busy} onClick={() => void queue.loadMore()}>{t('loadMore')}</Button>
        )}
      </div>
      {/* Outside the `space-y` box, whose margin would push the overlay down. */}
      {releasing && (
        <ReleaseShiftDialog
          item={releasing}
          busy={busy}
          errorKey={queue.releaseErrorKey}
          onConfirm={(reasonCode) => void queue.release(releasing.id, reasonCode)}
          onCancel={() => queue.startRelease(null)}
        />
      )}
    </PageContainer>
  );
}
