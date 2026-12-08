/**
 * CreateEnquadreFromListDrawer — "Crear evento" da lista GLOBAL de enquadres (spec 113, fatia 2). Primeiro a vacante, achada
 * pelo código do caso (`616#01`); escolhida, o drawer é o MESMO da aba da vacante (`CreateEnquadreEventDrawer`), com a vacante
 * no topo e "Cambiar" para voltar. Mesmo endpoint e mesma permissão da criação na vacante: nada novo no servidor.
 */
import { useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { SlideOverPanel } from '@presentation/components/molecules/SlideOverPanel/SlideOverPanel';
import { CreateEnquadreEventDrawer } from '@presentation/components/features/admin/VacancyDetail/Enquadre/CreateEnquadreEventDrawer';
import { useEnquadreAvailableWorkers } from '@hooks/admin/useEnquadreAvailableWorkers';
import { useVacancyCaseSearch } from '@hooks/admin/useVacancyCaseSearch';
import type { EnquadreVacancyOption } from '@domain/entities/EnquadreEvent';

interface Props {
  onCreated: () => void;
  onClose: () => void;
}

export function CreateEnquadreFromListDrawer({ onCreated, onClose }: Props): JSX.Element {
  const [vacancy, setVacancy] = useState<EnquadreVacancyOption | null>(null);
  if (!vacancy) return <VacancyStep onPick={setVacancy} onClose={onClose} />;
  return <EventStep key={vacancy.id} vacancy={vacancy} onChange={() => setVacancy(null)} onCreated={onCreated} onClose={onClose} />;
}

function VacancyStep({ onPick, onClose }: { onPick: (v: EnquadreVacancyOption) => void; onClose: () => void }): JSX.Element {
  const { t } = useTranslation();
  const tc = (key: string): string => t(`admin.enquadres.create.${key}`);
  const { options, status, term, search } = useVacancyCaseSearch();
  const empty = status === 'error' ? tc('searchError') : status === 'loading' ? tc('searching') : term === '' ? tc('typeCase') : tc('noResults');

  return (
    <SlideOverPanel isOpen modal onClose={onClose} ariaLabel={tc('title')} widthClassName="max-w-lg" testId="enquadres-create-drawer" closeAriaLabel={tc('close')}>
      <div className="px-6 pt-6 pb-4 border-b border-gray-600 shrink-0">
        <Heading level={2} weight="semibold" color="primary">{tc('title')}</Heading>
      </div>
      <div className="px-6 py-5 flex flex-col gap-2 flex-1">
        <Text as="span" size="2xs" color="primary" className="uppercase" id="enquadres-create-vacancy-label">{tc('vacancy')}</Text>
        <Combobox
          value=""
          onChange={(id) => { const v = options.find((o) => o.id === id); if (v) onPick(v); }}
          options={options.map((o) => ({ value: o.id, label: o.label }))}
          placeholder={tc('vacancyPlaceholder')}
          searchPlaceholder={tc('searchPlaceholder')}
          onSearchChange={search}
          serverSearchTerm={term}
          emptyMessage={empty}
          noResultsLabel={empty}
          aria-labelledby="enquadres-create-vacancy-label"
          data-testid="enquadres-create-vacancy"
        />
      </div>
      <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-gray-600 shrink-0">
        <Button variant="outline" size="sm" onClick={onClose} data-testid="enquadres-create-cancel">{tc('close')}</Button>
      </div>
    </SlideOverPanel>
  );
}

function EventStep({ vacancy, onChange, onCreated, onClose }: { vacancy: EnquadreVacancyOption; onChange: () => void; onCreated: () => void; onClose: () => void }): JSX.Element {
  const { t } = useTranslation();
  const available = useEnquadreAvailableWorkers(vacancy.id);
  return (
    <CreateEnquadreEventDrawer
      vacancyId={vacancy.id}
      workers={available.workers}
      workersStatus={available.status}
      onClose={onClose}
      onCreated={onCreated}
      onStaleData={() => { void available.reload(); }}
      header={(
        <div className="flex items-center justify-between gap-3" data-testid="enquadres-create-vacancy-chosen">
          <Text size="sm" color="primary">{t('admin.enquadres.create.vacancy')}: <span data-testid="enquadres-create-vacancy-label-chosen">{vacancy.label}</span></Text>
          <Button variant="outline" size="xs" onClick={onChange} data-testid="enquadres-create-vacancy-change">{t('admin.enquadres.create.change')}</Button>
        </div>
      )}
    />
  );
}
