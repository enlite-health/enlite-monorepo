import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';

interface MissingFieldsBadgesProps {
  /** `null`/`undefined` = the API could not compute the pending list (never shown as "complete"). */
  fields: string[] | null | undefined;
}

/** One neutral pill per pending registration token; label key `admin.blockedAttempts.missingField.<token>`. */
export function MissingFieldsBadges({ fields }: MissingFieldsBadgesProps): JSX.Element {
  const { t } = useTranslation();

  if (fields == null) {
    return (
      <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full">
        <Text as="span" size="xs" weight="medium" color="inherit">
          {t('admin.workerDetail.registrationUnverified')}
        </Text>
      </span>
    );
  }
  if (fields.length === 0) return <span className="text-slate-400">—</span>;

  return (
    <div className="flex flex-wrap gap-1">
      {fields.map((f) => (
        <span key={f} className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full">
          <Text as="span" size="xs" weight="medium" color="inherit">
            {t(`admin.blockedAttempts.missingField.${f}`, { defaultValue: f })}
          </Text>
        </span>
      ))}
    </div>
  );
}
