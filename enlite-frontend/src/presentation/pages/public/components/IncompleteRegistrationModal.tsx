import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { MissingFieldsList } from '@presentation/components/molecules/MissingFieldsList';
import {
  destinationFor,
  firstPendingTab,
  buildProfileUrl,
} from '@presentation/utils/incompleteFieldDestinations';

interface IncompleteRegistrationModalProps {
  missingFields: string[] | null;
  onClose: () => void;
  /** false: ir ao perfil não chama onClose (quem usa onClose para navegar, ex.: Prescreening → home, não sobrescreve o perfil). */
  closeOnNavigate?: boolean;
}

export function IncompleteRegistrationModal({
  missingFields,
  onClose,
  closeOnNavigate = true,
}: IncompleteRegistrationModalProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const allTokens = missingFields ?? [];
  const isEmpty = !missingFields || missingFields.length === 0;

  const handleFieldClick = (token: string): void => {
    const dest = destinationFor(token);
    navigate(buildProfileUrl(dest));
    if (closeOnNavigate) onClose();
  };

  const handleCompleteRegistration = (): void => {
    const tab = firstPendingTab(allTokens);
    navigate(buildProfileUrl({ tab }));
    if (closeOnNavigate) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-lg shadow-xl max-w-md w-full m-4 p-6 max-h-[80vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <Heading level={3} weight="semibold" color="primary" className="mb-2">
          {t('publicVacancy.incompleteModal.title')}
        </Heading>

        {isEmpty ? (
          <Text size="sm" weight="medium" color="muted" className="mb-4">
            {t('publicVacancy.incompleteModal.bodyGeneric')}
          </Text>
        ) : (
          <Text size="sm" weight="medium" color="muted" className="mb-4">
            {t('publicVacancy.incompleteModal.body')}
          </Text>
        )}

        <MissingFieldsList tokens={allTokens} onSelect={handleFieldClick} />

        {/* D4 (QA caça, rodada 4): redirectNotice só soma informação quando
            existe LISTA (diz o que vai acontecer depois de ver os itens
            específicos) — no estado genérico (isEmpty) o bodyGeneric já cobre
            a mesma ideia ("vamos te redirecionar pro perfil"), e mostrar os
            dois juntos repetia a mesma frase de dois jeitos. Comportamento
            COM lista (o que o /vacantes mostra hoje) não muda. */}
        {!isEmpty && (
          <Text size="sm" weight="medium" color="muted" className="mb-4 mt-4">
            {t('publicVacancy.incompleteModal.redirectNotice')}
          </Text>
        )}

        <div className="flex justify-end gap-3">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('publicVacancy.incompleteModal.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleCompleteRegistration}
          >
            {t('publicVacancy.incompleteModal.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}
