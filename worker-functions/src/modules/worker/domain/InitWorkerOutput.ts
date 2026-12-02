import { Worker } from './Worker';

/**
 * Discriminated union returned by InitWorkerUseCase.
 *
 *   status: 'ok'           — worker criado ou reconciliado por email; pode prosseguir.
 *   status: 'claim_pending' — phone bateu em ficha importada; OTP foi disparado via
 *                            Twilio Verify; claim deve ser confirmado antes de qualquer
 *                            operação no banco.
 *   status: 'not_registered' — chamada do app (canal app) sem ficha: nada foi criado (D734).
 *   `code` (FR-88/C-43): só no ramo de telefone de worker existente — OK, PHONE_LOCKED (status ok),
 *   CLAIM_PENDING (claim_pending) e PHONE_IN_USE / INVALID_PHONE (status phone_rejected).
 */
export type InitWorkerOutput =
  | { status: 'ok'; worker: Worker; code?: 'OK' | 'PHONE_LOCKED' }
  | {
      status: 'claim_pending';
      candidateWorkerId: string;
      phoneMasked: string;
      verificationSid: string;
      code?: 'CLAIM_PENDING';
    }
  // Login do app de conta sem ficha, com ficha importada reclamável de mesmo e-mail: nada foi enviado nem religado; o SMS só sai
  // quando a pessoa toca "Enviar código" (phone-verification/start com `claim: true`). `phoneHint` nunca traz o telefone inteiro.
  // `consentRequired`: a ficha de mesmo e-mail ainda não tem aceite (o app mostra a caixa e manda `consentAcceptedAt` no confirm).
  // `handoffUrl`: "No es mi celular" → WhatsApp da Luz (ausente se a env do número não existe).
  | { status: 'claim_available'; code: 'CLAIM_AVAILABLE'; phoneHint: { countryCode: string; last4: string }; consentRequired: boolean; handoffUrl?: string }
  | { status: 'not_registered' }
  | { status: 'phone_rejected'; code: 'PHONE_IN_USE' | 'INVALID_PHONE' };
