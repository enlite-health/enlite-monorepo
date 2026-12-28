import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { Button } from '@presentation/components/atoms/Button';
import { ActionErrorCard } from './ActionErrorCard';

const authService = new FirebaseAuthService();

const DEAD_LINK_CODES = ['auth/invalid-action-code', 'auth/expired-action-code', 'auth/user-disabled', 'auth/user-not-found'];

/**
 * Landing of the verification email link (`/auth/action?mode=verifyEmail`). The code is only redeemed on click:
 * email security scanners open links by themselves, which would spend the single-use code or confirm an address
 * nobody confirmed (https://firebase.google.com/docs/auth/custom-email-handler).
 */
export function EmailVerificationResult({ oobCode }: { oobCode: string }): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [status, setStatus] = useState<'ready' | 'verifying' | 'verified' | 'invalid' | 'failed'>(oobCode ? 'ready' : 'invalid');

  const verify = async (): Promise<void> => {
    setStatus('verifying');
    try {
      await authService.confirmEmailVerification(oobCode);
      setStatus('verified');
    } catch (err) {
      setStatus(DEAD_LINK_CODES.includes((err as { code?: string }).code ?? '') ? 'invalid' : 'failed');
    }
  };

  if (status === 'invalid') {
    return <ActionErrorCard titleKey="auth.action.linkInvalid" descriptionKey="auth.action.verifyLinkInvalidDesc" />;
  }
  if (status === 'verified') {
    return (
      <div className="flex flex-col items-center gap-5 text-center" role="status">
        <Heading level={2} weight="semibold" color="primary">{t('auth.action.emailVerified')}</Heading>
        <Text size="sm" color="tertiary">{t('auth.action.emailVerifiedDesc')}</Text>
        <Button variant="primary" size="md" onClick={() => navigate('/login', { replace: true })}>
          {t('auth.action.emailVerifiedContinue')}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-5 text-center">
      <Heading level={2} weight="semibold" color="primary">{t('auth.action.verifyEmailTitle')}</Heading>
      <Text size="sm" color="tertiary">{t('auth.action.verifyEmailDesc')}</Text>
      <Button variant="primary" size="md" isLoading={status === 'verifying'} onClick={() => void verify()}>
        {t('auth.action.verifyEmailButton')}
      </Button>
      {status === 'failed' && <Text size="sm" color="tertiary" role="alert">{t('auth.action.genericError')}</Text>}
    </div>
  );
}
