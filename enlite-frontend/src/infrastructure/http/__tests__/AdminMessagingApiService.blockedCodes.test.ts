import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken: vi.fn().mockResolvedValue('tok') })),
}));

import { INVITE_BLOCKED_CODES, blockedReasonMessage } from '../AdminMessagingApiService';
import es from '../../i18n/locales/es.json';
import ptBR from '../../i18n/locales/pt-BR.json';

// Spec 106 (DF-14, CA-20): a lista do front espelha `VACANCY_INVITE_CODES` do backend, lida do ARQUIVO.
const BACKEND = resolve(__dirname, '../../../../../worker-functions/src/modules/notification/application/VacancyInviteGuard.ts');
const NOVOS = ['NOT_AR_CONTACT', 'NO_VERIFIABLE_LINK', 'INVITE_IN_PROGRESS', 'PHONE_UNREADABLE', 'VERDICT_UNAVAILABLE'];

function backendCodes(): string[] {
  const src = readFileSync(BACKEND, 'utf8');
  const m = /VACANCY_INVITE_CODES\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(src);
  if (!m) throw new Error('VACANCY_INVITE_CODES não encontrado no backend (contagem zero seria "não medi")');
  return [...m[1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1]);
}

describe('códigos do veredito de convite — contrato front × back (CA-20)', () => {
  it('a lista do front = VACANCY_INVITE_CODES do backend (mesmo conjunto)', () => {
    const back = backendCodes();
    expect(back.length).toBeGreaterThanOrEqual(12);
    expect([...INVITE_BLOCKED_CODES].sort()).toEqual([...back].sort());
  });

  it('cada código tem chave i18n nos DOIS idiomas', () => {
    for (const code of INVITE_BLOCKED_CODES) {
      expect((es as any).admin.messaging.blocked[code], `es ${code}`).toEqual(expect.any(String));
      expect((ptBR as any).admin.messaging.blocked[code], `pt-BR ${code}`).toEqual(expect.any(String));
    }
  });

  it.each(NOVOS)('blockedReasonMessage(%s) devolve a chave i18n, não o `detail` PT-BR', (code) => {
    const t = ((k: string) => k) as never;
    expect(blockedReasonMessage(code, 'detalhe cru em português', t)).toBe(`admin.messaging.blocked.${code}`);
  });
});
