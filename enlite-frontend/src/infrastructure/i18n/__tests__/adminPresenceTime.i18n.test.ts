/**
 * Paridade es × pt-BR do ajuste de hora do painel (spec 126 F6, T604): mesmas chaves nos dois idiomas, nenhuma vazia, e todo enum que a tela
 * renderiza (motivo, tipo/estado do espelho, código de recusa do servidor) tem texto — senão a tela mostraria o código cru.
 */
import { describe, it, expect } from 'vitest';
import es from '../locales/es.json';
import pt from '../locales/pt-BR.json';
import { ADJUSTMENT_REASONS } from '@infrastructure/http/AdminPresenceReviewApiService';
import { adjustmentErrorKey } from '@presentation/pages/admin/presence-review/presenceReviewErrors';
import { ApiError } from '@infrastructure/http/ApiError';

const leaves = (o: unknown, p = ''): string[] =>
  o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => leaves(v, `${p}${k}.`)) : [p.slice(0, -1)];
const at = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((n, k) => (n as Record<string, unknown> | undefined)?.[k], o);

describe('adminPresenceTime i18n', () => {
  it('es e pt-BR têm as mesmas chaves, todas com texto, e o bloco não é vazio', () => {
    const a = leaves(es.adminPresenceTime).sort();
    expect(a.length).toBeGreaterThan(40);
    expect(leaves(pt.adminPresenceTime).sort()).toEqual(a);
    for (const k of a) {
      expect((at(es.adminPresenceTime, k) as string).trim(), `es ${k}`).not.toBe('');
      expect((at(pt.adminPresenceTime, k) as string).trim(), `pt ${k}`).not.toBe('');
    }
  });

  it('todo motivo, tipo e estado do espelho e código de recusa tem texto nos dois idiomas', () => {
    const paths = [
      ...ADJUSTMENT_REASONS.map((r) => `reasons.${r}`),
      ...['MEASURED', 'EXTENSION', 'ADJUSTMENT'].map((x) => `mirror.types.${x}`),
      ...['COUNTED', 'PENDING', 'REFUSED', 'OPEN'].map((x) => `mirror.states.${x}`),
      ...['NO_START', 'NO_END'].map((x) => `mirror.incomplete.${x}`),
      ...['ADJUSTMENT_INVERTED', 'ADJUSTMENT_SAME_ACTOR', 'ADJUSTMENT_OVERLAP', 'PERIOD_CLOSED', 'OCCURRENCE_NOT_FOUND', 'NOTE_REQUIRED'].map(
        (c) => adjustmentErrorKey(new ApiError({ success: false, error: 'x', code: c }, 422)).replace('adminPresenceTime.', ''),
      ),
    ];
    for (const p of paths) {
      expect(at(es.adminPresenceTime, p), `es ${p}`).toEqual(expect.any(String));
      expect(at(pt.adminPresenceTime, p), `pt ${p}`).toEqual(expect.any(String));
    }
  });
});
