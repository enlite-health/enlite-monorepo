import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { DetailSkeleton } from '@presentation/components/ui/skeletons';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { tabsVisibleFor, useActionGate, useContainerAccess } from '@presentation/hooks/useCellAccess';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import { screenById } from '@presentation/config/screenRegistry';
import { ContainerGate } from '@presentation/components/features/access';
import { useWorkerDetail } from '@hooks/admin/useWorkerDetail';
import { useAdminWorkerDocuments } from '@hooks/admin/useAdminWorkerDocuments';
import { useAdminAdditionalDocuments } from '@hooks/admin/useAdminAdditionalDocuments';
import { AdditionalDocumentsSection } from '@presentation/components/organisms/AdditionalDocumentsSection';
import { WorkerContactCard } from './WorkerContactCard';
import { WorkerPersonalInfoCard } from './WorkerPersonalInfoCard';
import { WorkerAddressCard } from './WorkerAddressCard';
import { WorkerProfileTabs } from './WorkerProfileTabs';
import { WORKER_TABS, type WorkerTab } from './workerTabs';
import { WorkerDocumentsCard } from './WorkerDocumentsCard';
import { WorkerEncuadresCard } from './WorkerEncuadresCard';
import { WorkerProfessionalCard } from './WorkerProfessionalCard';
import { WorkerAvailabilityCard } from './WorkerAvailabilityCard';
import { WorkerTestAccountToggle } from './WorkerTestAccountToggle';
import { WorkerLostDeviceCard } from './WorkerLostDeviceCard';
import { WorkerEditModal } from './WorkerEditModal';

interface WorkerDetailContentProps {
  workerId: string | undefined;
  /** Rendered above the cards (e.g. back link in page, title in modal). */
  header?: React.ReactNode;
  /** Rendered when the worker fails to load (page renders a full-screen fallback). */
  renderError?: (message: string) => React.ReactNode;
  /**
   * Enables the edit affordances (page only — the read-only profile modal
   * omits this). Still double-gated pela célula `worker:write` em runtime.
   */
  allowEdit?: boolean;
  /** Called after the edit drawer saves, so the host (page title) refetches its own copy of the worker. */
  onWorkerSaved?: () => void;
}

/**
 * Reusable body of the worker detail view. Consumed by both WorkerDetailPage
 * (full page) and WorkerProfileModal (read-only overlay). Owns the data
 * fetching, tab state and card layout — read-only except for document review
 * (page) and the test-account toggle.
 */
export function WorkerDetailContent({ workerId, header, renderError, allowEdit = false, onWorkerSaved }: WorkerDetailContentProps): JSX.Element {
  const { t } = useTranslation();
  // Editar o perfil chama PATCH /workers/:id/profile → worker:write. Sem papel:
  // a célula é o freio, e com o engine desligado o gate deixa passar (D268).
  const workerWriteGate = useActionGate('worker', 'update');
  const canEdit = allowEdit && workerWriteGate.allowed;
  // Doc adicional: POST .../additional-documents(/upload-url) → worker_document:write;
  // DELETE .../additional-documents/:docId → worker_document:delete. D269 — o
  // `AdditionalDocumentsSection` é COMPARTILHADO com o autoatendimento do
  // worker (`DocumentsTab`), então o gate mora aqui (call site admin), não no componente.
  const additionalDocWriteGate = useActionGate('worker_document', 'create');
  const additionalDocDeleteGate = useActionGate('worker_document', 'delete');
  const { worker, isLoading, error, refetch, patchDocuments, patchDocumentValidations } = useWorkerDetail(workerId);
  const [activeTab, setActiveTab] = useState<WorkerTab>('documents');
  const [isEditOpen, setIsEditOpen] = useState(false);
  // D286: cada container da ficha tem célula própria (a API já projetou a resposta — o card só
  // some). Uma aba existe se algum container dela for legível; placeholders existem sempre.
  const dossier = useContainerAccess('worker_pii');
  const documentos = useContainerAccess('worker_document');
  const permissions = useAdminAuthStore((s) => s.authz?.permissions);
  const enforcement = useAdminAuthStore((s) => s.authz?.enforcement);
  const visibleTabs = tabsVisibleFor(screenById('workers.detail'), WORKER_TABS, permissions, enforcement);
  const shownTab: WorkerTab | null = visibleTabs.includes(activeTab) ? activeTab : (visibleTabs[0] ?? null);

  const docsOptions = useMemo(
    () => ({ onDocumentsChange: patchDocuments, onValidationChange: patchDocumentValidations }),
    [patchDocuments, patchDocumentValidations],
  );
  const docs = useAdminWorkerDocuments(workerId ?? '', docsOptions);
  const additionalDocs = useAdminAdditionalDocuments(workerId ?? '');
  const { fetchDocuments: fetchAdditionalDocs } = additionalDocs;

  // GET …/additional-documents é worker_document:read: sem o container, a consulta nem sai.
  useEffect(() => { if (documentos.visible) fetchAdditionalDocs(); }, [documentos.visible, fetchAdditionalDocs]);

  if (isLoading) return <DetailSkeleton />;

  if (error || !worker) {
    const message = error ?? t('admin.workerDetail.notFound');
    if (renderError) return <>{renderError(message)}</>;
    return (
      <div className="flex items-center justify-center py-12">
        <Heading level={3} color="inherit" className="text-red-600">{message}</Heading>
      </div>
    );
  }

  return (
    <div>
      {header}

      {/* Row 1: Contact + Personal Info (2 columns) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        <ContainerGate resource="worker_contact">
        <WorkerContactCard
          status={worker.status}
          firstName={worker.firstName}
          lastName={worker.lastName}
          email={worker.email}
          phone={worker.phone}
          whatsappPhone={worker.whatsappPhone}
          profilePhotoUrl={worker.profilePhotoUrl}
          documentType={worker.documentType}
          documentNumber={worker.documentNumber}
          platform={worker.platform}
          dataSources={worker.dataSources}
          createdAt={worker.createdAt}
          updatedAt={worker.updatedAt}
          missingFields={worker.missingFields}
        />
        </ContainerGate>
        <WorkerPersonalInfoCard
          workerId={worker.id}
          birthDate={worker.birthDate}
          sex={worker.sex}
          gender={worker.gender}
          sexualOrientation={worker.sexualOrientation}
          race={worker.race}
          religion={worker.religion}
          languages={worker.languages}
          weightKg={worker.weightKg}
          heightCm={worker.heightCm}
          tags={worker.tags ?? []}
          onEdit={canEdit ? () => setIsEditOpen(true) : undefined}
          showDossier={dossier.visible}
        />
      </div>

      {canEdit && dossier.visible && isEditOpen && (
        <WorkerEditModal
          worker={worker}
          onClose={() => setIsEditOpen(false)}
          onSaved={() => { refetch(); onWorkerSaved?.(); }}
        />
      )}

      {/* Admin-only: test-account toggle */}
      <WorkerTestAccountToggle workerId={worker.id} initialIsTest={worker.isTest} />

      {/* "Celular perdido" (spec 077, D795): só na página (ação, não leitura); o card se esconde sem a célula worker_device:revoke */}
      {allowEdit && <WorkerLostDeviceCard workerId={worker.id} />}

      {/* Row 2: Address (full-width) — célula própria de endereço, a mesma do mapa (lex P2) */}
      <ContainerGate resource="worker_address">
        <div className="mb-6">
          <WorkerAddressCard
            serviceAreas={worker.serviceAreas ?? []}
            location={worker.location}
          />
        </div>
      </ContainerGate>

      {/* Row 3: Professional Data (full-width) */}
      <div className="mb-6">
        <WorkerProfessionalCard
          profession={worker.profession}
          occupation={worker.occupation}
          knowledgeLevel={worker.knowledgeLevel}
          titleCertificate={worker.titleCertificate}
          experienceTypes={worker.experienceTypes}
          yearsExperience={worker.yearsExperience}
          preferredTypes={worker.preferredTypes}
          preferredAgeRange={worker.preferredAgeRange}
          languages={worker.languages}
          linkedinUrl={worker.linkedinUrl}
        />
      </div>

      {/* Tab Navigation */}
      {shownTab !== null && (
        <div className="mb-6">
          <WorkerProfileTabs activeTab={shownTab} onTabChange={setActiveTab} visibleTabs={visibleTabs} />
        </div>
      )}

      {/* Tab Content */}
      <div className="mb-6">
        {shownTab === 'encuadres' && (
          <ContainerGate resource="match">
            <WorkerEncuadresCard encuadres={worker.encuadres ?? []} />
          </ContainerGate>
        )}
        {shownTab === 'documents' && (
          <ContainerGate resource="worker_document">
          <WorkerDocumentsCard
            documents={worker.documents}
            profession={worker.profession}
            onUpload={docs.uploadDocument}
            onDelete={docs.deleteDocument}
            onView={docs.viewDocument}
            onValidate={docs.validateDocument}
            onInvalidate={docs.invalidateDocument}
            loadingTypes={docs.loadingTypes}
            errors={docs.errors}
            documentValidations={worker.documents?.documentValidations}
          >
            <AdditionalDocumentsSection
              documents={additionalDocs.documents}
              onUpload={additionalDocs.uploadDocument}
              onDelete={additionalDocs.deleteDocument}
              onView={additionalDocs.viewDocument}
              isLoading={additionalDocs.isLoading}
              canUpload={!additionalDocWriteGate.denied}
              canDelete={!additionalDocDeleteGate.denied}
            />
          </WorkerDocumentsCard>
          </ContainerGate>
        )}
        {shownTab === 'availability' && (
          <WorkerAvailabilityCard availability={worker.availability ?? []} />
        )}
        {shownTab === 'financial' && (
          <PlaceholderTab label={t('admin.workerDetail.tabs.financial')} />
        )}
        {shownTab === 'history' && (
          <PlaceholderTab label={t('admin.workerDetail.tabs.history')} />
        )}
      </div>
    </div>
  );
}

function PlaceholderTab({ label }: { label: string }) {
  const { t } = useTranslation();
  return (
    <div className="bg-white rounded-card border-2 border-gray-600 p-6 sm:px-8 sm:py-10 flex items-center justify-center min-h-[200px]">
      <Text size="sm" color="muted">
        {label} — {t('admin.workerDetail.comingSoon')}
      </Text>
    </div>
  );
}
