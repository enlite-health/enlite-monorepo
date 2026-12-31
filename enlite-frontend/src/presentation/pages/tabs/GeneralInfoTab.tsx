import { useState, useRef, useEffect, memo } from 'react';
import { useForm, type FieldPath } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslation } from 'react-i18next';
import { useWorkerRegistrationStore } from '@presentation/stores/workerRegistrationStore';
import { generalInfoSchema, GeneralInfoFormData } from '@presentation/validation/workerRegistrationSchemas';
import { useWorkerApi } from '@presentation/hooks/useWorkerApi';
import { ApiError } from '@infrastructure/http/ApiError';
import { compressImage } from '@presentation/utils/imageCompression';
import { formatDateFromISO, parseDateToISO } from '@presentation/hooks/useMask';
import { useAutoSave } from '@presentation/hooks/useAutoSave';
import { useToast } from '@presentation/hooks/useToast';
import { resolveAutosaveError } from '@presentation/utils/resolveAutosaveError';
import { Text } from '@presentation/components/atoms/Text';
import { GeneralInfoFormFields } from './GeneralInfoFormFields';
import { PhoneVerificationModal } from '@presentation/components/features/auth/PhoneVerificationModal';
import { PhoneConflictModal } from '@presentation/components/shared/PhoneConflictModal/PhoneConflictModal';
import { WorkerApiService, AccountLinkLookupResponse } from '@infrastructure/http/WorkerApiService';

const TYPING_SAVE_DELAY_MS = 1500;

export const GeneralInfoTab = memo(function GeneralInfoTab(): JSX.Element {
  const { t } = useTranslation();
  const { saveGeneralInfo } = useWorkerApi();

  const data = useWorkerRegistrationStore((state) => state.data);
  const isFieldReadonly = useWorkerRegistrationStore((state) => state.isFieldReadonly);
  const hydrateFromServer = useWorkerRegistrationStore((state) => state.hydrateFromServer);
  // Spec 025 (opção A, 21/09): veredito FRESCO do backend, recalculado a cada
  // hydrateFromServer — ver comentário no store.
  const birthDateInvalid = useWorkerRegistrationStore((state) => state.birthDateInvalid);
  // Celular verificado (emenda 077 §6): selo lido do servidor, nunca calculado aqui.
  const phoneVerification = useWorkerRegistrationStore((state) => state.phoneVerification) ?? null;
  const [profilePhotoPreview, setProfilePhotoPreview] = useState<string | null>(data.generalInfo.profilePhoto || null);
  const showToast = useToast();

  // Modal do código do celular: `verify` = número atual, `change` = número novo / primeiro número.
  const [phoneModal, setPhoneModal] = useState<'verify' | 'change' | null>(null);

  // Vínculo self-service por colisão de telefone (`PHONE_IN_USE` do start da verificação).
  // Enquanto a modal está aberta, TODO toast do autosave é suprimido — no caso
  // Edith os toasts de sucesso dos outros campos abafavam o erro do telefone.
  const [phoneConflict, setPhoneConflict] = useState<{ phoneEntered: string; lookupData: AccountLinkLookupResponse } | null>(null);
  const phoneConflictOpenRef = useRef(false);
  phoneConflictOpenRef.current = phoneConflict !== null;

  const form = useForm<GeneralInfoFormData>({
    resolver: zodResolver(generalInfoSchema) as import('react-hook-form').Resolver<GeneralInfoFormData>,
    defaultValues: {
      fullName: data.generalInfo.fullName || '',
      lastName: data.generalInfo.lastName || '',
      cpf: data.generalInfo.cpf || '',
      phone: data.generalInfo.phone || '',
      email: data.generalInfo.email || '',
      birthDate: formatDateFromISO(data.generalInfo.birthDate || '') || '',
      sex: (data.generalInfo.sex?.toLowerCase() as 'male' | 'female' | undefined) || undefined,
      gender: (data.generalInfo.gender?.toLowerCase() as 'male' | 'female' | 'other' | undefined) || undefined,
      documentType: (data.generalInfo.documentType as 'CUIL_CUIT' | 'CPF' | 'RG' | 'CNH') || 'CUIL_CUIT',
      professionalLicense: data.generalInfo.professionalLicense || '',
      languages: data.generalInfo.languages?.length ? (data.generalInfo.languages as Array<'pt' | 'es' | 'en'>) : [],
      profession: (data.generalInfo.profession as 'AT' | 'CAREGIVER' | 'NURSE' | 'KINESIOLOGIST' | 'PSYCHOLOGIST' | undefined) || undefined,
      knowledgeLevel: (data.generalInfo.knowledgeLevel as 'SECONDARY' | 'TERTIARY' | 'TECNICATURA' | 'BACHELOR' | 'POSTGRADUATE' | 'MASTERS' | 'DOCTORATE' | undefined) || undefined,
      experienceTypes: data.generalInfo.experienceTypes?.length ? (data.generalInfo.experienceTypes as Array<'adicciones' | 'psicosis' | 'trastorno_alimentar' | 'trastorno_bipolaridad' | 'trastorno_ansiedad' | 'trastorno_discapacidad_intelectual' | 'trastorno_depresivo' | 'trastorno_neurologico' | 'trastorno_opositor_desafiante' | 'trastorno_psicologico' | 'trastorno_psiquiatrico'>) : [],
      yearsExperience: (data.generalInfo.yearsExperience as '0_2' | '3_5' | '6_10' | '10_plus' | undefined) || undefined,
      preferredTypes: data.generalInfo.preferredTypes?.length ? (data.generalInfo.preferredTypes as Array<'adicciones' | 'psicosis' | 'trastorno_alimentar' | 'trastorno_bipolaridad' | 'trastorno_ansiedad' | 'trastorno_discapacidad_intelectual' | 'trastorno_depresivo' | 'trastorno_neurologico' | 'trastorno_opositor_desafiante' | 'trastorno_psicologico' | 'trastorno_psiquiatrico'>) : [],
      preferredAgeRange: data.generalInfo.preferredAgeRange?.length ? (data.generalInfo.preferredAgeRange as Array<'children' | 'adolescents' | 'adults' | 'elderly'>) : [],
      profilePhoto: data.generalInfo.profilePhoto || null,
    },
    // on-blur: valida quando o campo perde o foco (e re-valida ao digitar
    // depois disso). Evita "erro no 1º caractere" de Nombre/CUIL durante a
    // digitação — ver ebrain:docs/arquitetura/repos/infra/docs/features/worker-registration-ux/ux-review-2026-06-28.md.
    mode: 'onTouched',
  });

  const { getValues } = form;

  // F13: a failed save marks the field the person just touched (border + message); the next successful save clears it.
  const lastEditedRef = useRef<FieldPath<GeneralInfoFormData>>();
  useEffect(() => {
    const subscription = form.watch((_values, { name }) => {
      if (name) lastEditedRef.current = name;
    });
    return () => subscription.unsubscribe();
  }, [form]);

  // O formulário é populado pelos `defaultValues` acima, que leem do store
  // (Zustand). A WorkerProfilePage já fez `getProgress()` + `hydrateFromServer()`
  // ANTES de renderizar esta aba, e o hydrate PRESERVA o valor local quando o
  // backend devolve null (`serverData.firstName || store.fullName`).
  //
  // IMPORTANTE: NÃO refazer aqui um `getProgress()` + `reset()`. A versão
  // anterior fazia `reset({ fullName: workerData.firstName || '' })`, o que
  // SOBRESCREVIA com '' o nome que o hydrate tinha preservado — era exatamente
  // o "campo aparece e some" (reproduzido em prod, 2026-06-29). O store é a
  // fonte única; o reset duplicado só reintroduzia a corrida e o data-loss.

  // Monta o payload do autosave.
  //
  // `phone` NÃO entra mais (emenda do celular verificado, §6, AC-16): o telefone só
  // muda pela rota de verificação, com código mandado ao número novo. O servidor
  // também recusa a troca sem código (`PHONE_CHANGE_REQUIRES_VERIFICATION`).
  //
  // Todos os OUTROS campos continuam sempre presentes de propósito: no backend
  // eles são overwrite direto (não COALESCE), então omitir qualquer um gravaria
  // NULL por cima — o data-loss de "campo some" que essa tela já sofreu. O store
  // é a fonte única e já está hidratado, então reenviar os valores atuais é
  // idempotente e seguro.
  const buildSavePayload = (formData: GeneralInfoFormData) => ({
    firstName: formData.fullName?.split(' ')[0] || formData.fullName || '',
    lastName: formData.lastName || '',
    sex: formData.sex as 'male' | 'female',
    gender: formData.gender as 'male' | 'female' | 'other',
    birthDate: formData.birthDate ? parseDateToISO(formData.birthDate) : undefined,
    documentType: 'CUIL_CUIT',
    documentNumber: formData.cpf || '',
    profilePhotoUrl: formData.profilePhoto || undefined,
    languages: formData.languages || [],
    profession: formData.profession as 'AT' | 'CAREGIVER' | 'NURSE' | 'KINESIOLOGIST' | 'PSYCHOLOGIST',
    knowledgeLevel: formData.knowledgeLevel as 'SECONDARY' | 'TERTIARY' | 'TECNICATURA' | 'BACHELOR' | 'POSTGRADUATE' | 'MASTERS' | 'DOCTORATE',
    titleCertificate: formData.professionalLicense || '',
    experienceTypes: formData.experienceTypes || [],
    yearsExperience: formData.yearsExperience as '0_2' | '3_5' | '6_10' | '10_plus',
    preferredTypes: formData.preferredTypes || [],
    preferredAgeRange: formData.preferredAgeRange || [],
    termsAccepted: true,
    privacyAccepted: true,
  });

  // Traduz o erro de salvamento para uma mensagem amigável.
  // Erros com código conhecido (ex.: PHONE_NOT_AVAILABLE) viram mensagem
  // localizada — nunca expomos a mensagem crua do backend (que pode conter
  // detalhes de SQL/constraint) diretamente ao worker.
  const resolveSaveErrorMessage = (error: unknown): string => {
    if (error instanceof ApiError && error.code === 'PHONE_NOT_AVAILABLE') {
      return t(
        'workerRegistration.generalInfo.phoneNotAvailable',
        'El teléfono ingresado no puede ser utilizado.',
      );
    }
    if (error instanceof ApiError && error.code === 'INVALID_PHONE') {
      return t('phoneVerification.modal.errorInvalidPhone');
    }
    return resolveAutosaveError(error, t, 'workerRegistration.generalInfo.saveError');
  };

  // `PHONE_IN_USE` no start da verificação → tenta abrir o vínculo self-service via
  // LOOKUP (SEM código: o OTP só dispara no clique em "vincular"). Lookup só sucede
  // quando a dona é conta REAL e ACCOUNT_LINK_ENABLED está ligada; 404 (flag OFF),
  // USE_CLAIM ou erro → fallback: toast "número não pode ser usado".
  const tryOpenPhoneConflict = async (phoneEntered: string): Promise<boolean> => {
    if (!phoneEntered) return false;
    try {
      const lookupData = await WorkerApiService.lookupAccountLink(phoneEntered);
      setPhoneConflict({ phoneEntered, lookupData });
      return true;
    } catch {
      return false;
    }
  };

  const handlePhoneInUse = (phoneEntered: string): void => {
    setPhoneModal(null);
    void tryOpenPhoneConflict(phoneEntered).then((opened) => {
      if (!opened) {
        showToast(
          t('workerRegistration.generalInfo.phoneNotAvailable', 'El teléfono ingresado no puede ser utilizado.'),
          'error',
          'profile-save',
        );
      }
    });
  };

  // Código confirmado: o selo só muda DEPOIS de reler o cadastro no servidor.
  const handlePhoneVerified = (): void => {
    setPhoneModal(null);
    void WorkerApiService.getProgress()
      .then((progress) => {
        hydrateFromServer(progress);
        form.setValue('phone', progress.phone ?? '');
      })
      .catch(() => { /* leitura best-effort: sem ela o selo não muda (falha fechada) */ });
  };

  const triggerSave = useAutoSave(
    async () => {
      const values = getValues();
      const saved = await saveGeneralInfo(buildSavePayload(values));
      const edited = lastEditedRef.current;
      if (edited && form.getFieldState(edited).error?.type === 'save') form.clearErrors(edited);

      // O 200 desta rota tem DOIS ramos (contrato: `WorkerGeneralInfoOk200`).
      // O degradado — `{ message, missingFields: null }` — significa "gravei,
      // mas não consegui reler": vem SEM nenhum campo de perfil.
      //
      // 🔒 Entregar esse objeto ao hidratador autoritativo APAGA o cadastro:
      // campo ausente vira vazio, o store (persistido em localStorage) fica
      // zerado e, ao remontar a aba, o autosave grava o cadastro VAZIO no banco
      // — com toast verde. Medido pelo gate em 08/09/2026, e é pior que o bug
      // que este arquivo conserta. Autoritativo só sobre um PERFIL de verdade.
      const confirmado = typeof (saved as { id?: unknown }).id === 'string';

      if (confirmado) {
        // Sincroniza o store com o que o SERVIDOR gravou — nunca com o payload
        // que acabamos de mandar. Era essa a origem do defeito de 08/09/2026: o
        // cliente afirmava o próprio envio, o telefone que o backend não
        // persistiu seguia na tela (e no localStorage), e a prestadora via o
        // número dela enquanto o sistema recusava a postulação por falta dele.
        hydrateFromServer(saved, { authoritative: true });
        // Rebaselina o dirty com o que o SERVIDOR gravou (mantém os valores na tela).
        form.reset({ ...values, phone: saved.phone ?? '' }, { keepValues: true });
      }
      // Escrita NÃO confirmada: não mexe no store nem no baseline. O que está na
      // tela continua sendo o que a pessoa digitou, e segue "sujo" para ser
      // reenviado — nunca afirmamos um estado que o servidor não confirmou.

      // Modal de vínculo aberta → suprime o toast (não abafar o fluxo).
      if (!phoneConflictOpenRef.current) {
        showToast(
          confirmado
            ? t('profile.saveSuccess', 'Información guardada con éxito')
            : t('profile.saveUnconfirmed', 'Guardado, pero no pudimos confirmar. Revisá los datos.'),
          confirmado ? 'success' : 'error',
          'profile-save',
        );
      }
    },
    500,
    (error) => {
      if (phoneConflictOpenRef.current) return; // modal aberta → sem toasts
      const message = resolveSaveErrorMessage(error);
      if (lastEditedRef.current) form.setError(lastEditedRef.current, { type: 'save', message });
      showToast(message, 'error', 'profile-save');
    },
  );

  const handleProfilePhotoUpload = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onloadend = async () => {
      try {
        const result = reader.result as string;
        const compressed = await compressImage(result, 400, 400, 0.8);
        setProfilePhotoPreview(compressed);
        form.setValue('profilePhoto', compressed);
        triggerSave();
      } catch {
        const result = reader.result as string;
        setProfilePhotoPreview(result);
        form.setValue('profilePhoto', result);
        triggerSave();
      }
    };
    reader.readAsDataURL(file);
  };

  // Typing saves after a pause (blur keeps the short delay). A half-typed birth date never
  // saves: `parseDateToISO` would hand the server "12/0" as if it were a date.
  const handleInput = (event: React.FormEvent<HTMLFormElement>): void => {
    const target = event.target as HTMLInputElement;
    if (target.id === 'birthDate' && target.value.replace(/\D/g, '').length !== 8) return;
    triggerSave(TYPING_SAVE_DELAY_MS);
  };

  const profilePhotoElement = (
    <>
      <div className="w-16 h-16 relative flex items-center justify-center overflow-hidden rounded-full">
        {profilePhotoPreview ? (
          <img src={profilePhotoPreview} alt="Profile" className="w-full h-full object-cover" />
        ) : (
          <div className="w-16 h-16 bg-gray-300 rounded-full flex items-center justify-center">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" className="text-gray-400">
              <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" fill="currentColor" />
            </svg>
          </div>
        )}
      </div>
      <label className="px-4 py-2 bg-primary text-white rounded-pill font-lexend font-medium text-sm hover:bg-primary/90 transition-colors cursor-pointer">
        {t('workerRegistration.generalInfo.addProfilePhoto')}
        <input type="file" accept="image/*" onChange={handleProfilePhotoUpload} className="hidden" />
      </label>
    </>
  );

  return (
    <>
      <form
        onSubmit={(e) => e.preventDefault()}
        onBlur={triggerSave}
        onInput={handleInput}
        className="flex flex-col gap-6 w-full"
      >
        <GeneralInfoFormFields
          form={form}
          isFieldReadonly={isFieldReadonly}
          triggerSave={triggerSave}
          profilePhotoElement={profilePhotoElement}
          birthDateInvalid={birthDateInvalid}
          phoneVerification={phoneVerification}
          onVerifyPhone={() => setPhoneModal('verify')}
          onChangePhone={() => setPhoneModal('change')}
        />
        <Text as="p" size="xs" color="secondary" aria-live="polite" data-testid="autosave-status">
          {triggerSave.status && triggerSave.status !== 'idle' && t(`profile.saveStatus.${triggerSave.status}`)}
        </Text>
      </form>

      {phoneModal && (
        <PhoneVerificationModal
          open
          mode={phoneModal}
          currentPhone={getValues().phone || ''}
          onVerified={handlePhoneVerified}
          onPhoneInUse={handlePhoneInUse}
          onClose={() => setPhoneModal(null)}
        />
      )}

      {phoneConflict && (
        <PhoneConflictModal
          open
          phoneEntered={phoneConflict.phoneEntered}
          lookupData={phoneConflict.lookupData}
          onClose={() => setPhoneConflict(null)}
          onLinked={() => {
            // Merge concluído: o telefone agora vive na conta logada e o status
            // pode ter mudado (REGISTERED). Re-hydrata do servidor — fonte única.
            void WorkerApiService.getProgress()
              .then((progress) => hydrateFromServer(progress))
              .catch(() => { /* resumo já informa o resultado; hydrate é best-effort */ });
          }}
        />
      )}
    </>
  );
});
