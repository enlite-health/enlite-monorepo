import type { AuthMiddleware } from '@modules/identity/interfaces/middleware/AuthMiddleware';
import { createPhoneVerificationRoutes } from '../phoneVerificationRoutes';

// A porta do OTP decide pela ação sobre a Account do token (`account:verify_phone`), não por `worker:update`: quem reclama
// uma ficha importada ainda não tem ficha, e `worker:update` nega esse login por falta de recurso (403). O e2e pela borda
// (tests/e2e/phone-verification-porta-cedar) prova o efeito; este trava o par pedido ao motor.
describe('phoneVerificationRoutes — par de permissão da porta', () => {
  it('start e confirm pedem exatamente account:verify_phone (e mais nenhum outro par)', () => {
    const pedidos: Array<[string, string]> = [];
    const passa = () => (_q: unknown, _s: unknown, next: () => void) => next();
    const authMiddleware = {
      requireAuth: passa,
      requirePermission: (recurso: string, acao: string) => { pedidos.push([recurso, acao]); return passa(); },
    } as unknown as AuthMiddleware;

    createPhoneVerificationRoutes({} as never, authMiddleware);

    expect(pedidos).toEqual([['account', 'verify_phone']]);
  });
});
