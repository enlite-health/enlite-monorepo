import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { buildProfileUrl, destinationFor } from '@presentation/utils/incompleteFieldDestinations';
import { buildPendingRows } from '@presentation/utils/pendingRows';

/**
 * RegistrationLockedNotice — o ÚNICO bloco que ocupa o lugar do mapa e da lista de vagas enquanto o cadastro do prestador está
 * incompleto (096): visual desabilitado, mensagem genérica, botão "Completar registro". Só cadeado + frase (spec 131, F04/F06): quem
 * lista o que falta é o `PendingTasksCard`. O botão leva ao 1º campo que falta (`missingFields` do servidor); sem `missingFields`,
 * ao perfil.
 */
interface RegistrationLockedNoticeProps {
  missingFields?: string[];
}

export function RegistrationLockedNotice({ missingFields = [] }: RegistrationLockedNoticeProps): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const firstRow = buildPendingRows(missingFields)[0];
  return (
    <section
      data-testid="complete-profile-notice"
      aria-labelledby="registration-locked-title"
      className="mb-6 rounded-[20px] border border-[#d9d9d9] bg-gray-50 p-6 font-lexend"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0 rounded-full bg-gray-200 p-2 text-[#4b4b4b]" aria-hidden="true"><Lock size={18} /></span>
        <div className="min-w-0 flex-1">
          <h2 id="registration-locked-title" className="text-lg font-semibold text-[#4b4b4b]">{t('registrationLocked.title')}</h2>
          <p className="mt-1 text-sm text-[#4b4b4b]">{t('registrationLocked.text')}</p>
          <button
            type="button"
            data-testid="complete-profile-cta"
            onClick={() => navigate(firstRow ? buildProfileUrl(destinationFor(firstRow.firstToken)) : '/worker/profile')}
            className="mt-4 rounded-full bg-[#180149] px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-[#2a014d]"
          >
            {t('registrationLocked.cta')}
          </button>
        </div>
      </div>
    </section>
  );
}
