import { useTranslation } from 'react-i18next';
import { AlertCircle, ChevronRight } from 'lucide-react';
import { Text } from '@presentation/components/atoms/Text';
import { destinationFor } from '@presentation/utils/incompleteFieldDestinations';

interface MissingFieldsListProps {
  tokens: string[];
  onSelect: (token: string) => void;
}

/**
 * Lists the registration fields still missing, grouped by destination tab
 * (registration vs documents). Single source for the vacancy modal, the home
 * lock card and the closing modal.
 */
export function MissingFieldsList({ tokens, onSelect }: MissingFieldsListProps) {
  const { t } = useTranslation();
  if (tokens.length === 0) return null;

  // Bucket by real destination, not by prefix: the aggregated `worker_documents`
  // token has no `doc_` prefix but its tab is 'documents'.
  const groups = [
    { title: 'registrationTitle', items: tokens.filter((f) => destinationFor(f).tab !== 'documents') },
    { title: 'documentsTitle', items: tokens.filter((f) => destinationFor(f).tab === 'documents') },
  ];

  return (
    // Clarity records the logged-in provider's session: mask the whole container (lex C3).
    <div data-clarity-mask="True" data-testid="incomplete-modal-pending-list">
      {groups
        .filter((g) => g.items.length > 0)
        .map((g) => (
          <div key={g.title} className="mb-3">
            <Text size="sm" weight="semibold" color="primary" className="mb-1.5">
              {t(`publicVacancy.incompleteModal.${g.title}`)}
            </Text>
            <div className="flex flex-col gap-1">
              {g.items.map((token) => {
                const label = t(`publicVacancy.incompleteModal.fields.${token}`, { defaultValue: token });
                return (
                  <button
                    key={token}
                    type="button"
                    data-testid={`missing-field-${token}`}
                    onClick={() => onSelect(token)}
                    aria-label={t('publicVacancy.incompleteModal.goToField', { field: label })}
                    className="flex items-center gap-2 rounded px-1 py-0.5 text-left transition-colors hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-red-300 group"
                  >
                    <AlertCircle className="w-4 h-4 text-red-500 shrink-0" />
                    <Text as="span" size="sm" weight="medium" color="inherit" className="text-red-600 group-hover:underline flex-1">
                      {label}
                    </Text>
                    <ChevronRight className="w-3.5 h-3.5 text-red-400 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
                  </button>
                );
              })}
            </div>
          </div>
        ))}
    </div>
  );
}
