import { z } from 'zod';
import { ADJUSTMENT_DECISIONS, ADJUSTMENT_REASONS } from '../../application/ports/PresenceTimePorts';

/** A borda do ajuste de hora (spec 126 F5): só FORMA. A regra (janela, 16 h, sobreposição, `note` em OTHER) é do attendance. `requested_by_uid` NUNCA vem do corpo. */
const isoWithZone = z.string().datetime({ offset: true });

export const presenceTimePendingQuerySchema = z.object({ country: z.string().regex(/^[A-Z]{2}$/).optional() }).strict();

export const presenceTimeRequestBodySchema = z
  .object({
    adjustment_id: z.string().uuid(),
    occurrence_id: z.string().uuid(),
    slot_id: z.string().uuid(),
    on_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    worker_id: z.string().uuid(),
    country: z.string().regex(/^[A-Z]{2}$/),
    adjusted_from: isoWithZone,
    adjusted_to: isoWithZone,
    reason_code: z.enum(ADJUSTMENT_REASONS),
    note: z.string().max(280).nullable().optional(),
  })
  .strict();

/** `YYYY-MM-DD` de um dia que EXISTE no calendário: o regex sozinho aceita `2026-13-45` e `2026-02-30`; o `Date` UTC "rola" o dia (02-30 → 03-02) ou vira Invalid Date (mês 13), então a ida-e-volta o denuncia. */
const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d); }, { message: 'data inexistente no calendário' });

/** Turnos do prestador no dia (spec 126 F10): só FORMA. Qualquer outra chave → 400. */
export const presenceTimeShiftsQuerySchema = z
  .object({ workerId: z.string().uuid(), date: calendarDate, country: z.string().regex(/^[A-Z]{2}$/) })
  .strict();

export const presenceTimeDecisionParamsSchema = z.object({ id: z.string().uuid() });

export const presenceTimeMirrorParamsSchema = z.object({ occurrence: z.string().uuid() });

export const presenceTimeDecisionBodySchema = z.object({ state: z.enum(ADJUSTMENT_DECISIONS) }).strict(); // `decided_by_uid` é o uid do ator autenticado

/** Fechar/reabrir o período (spec 126 F8): só país e o dia 1 do mês. O uid NUNCA vem do corpo (`.strict()` recusa `actor_uid`). */
export const payrollPeriodBodySchema = z.object({ country: z.string().regex(/^[A-Z]{2}$/), period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/) }).strict();
