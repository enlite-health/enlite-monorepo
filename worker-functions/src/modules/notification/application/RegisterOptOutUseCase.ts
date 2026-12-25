import { Pool } from 'pg';

export interface RegisterOptOutInput {
  /** Um dos dois basta: workerId (canal Luz/MCP) OU phone (webhooks). */
  workerId?: string;
  /** Aceita "whatsapp:+NNN" ou "+NNN" — normalizado internamente. */
  phone?: string;
  /** Motivo persistido (default 'user_request'). */
  reason?: string;
  /** Origem da baixa: 'whatsapp_inbound' | 'periskope_inbound' | 'luz_conversation'… */
  source: string;
}

export interface RegisterOptOutResult {
  ok: boolean;
  workerId: string | null;
}

/**
 * Fonte ÚNICA da supressão POR PEDIDO do worker (opt-out).
 *
 * Resolve o worker por id OU por phone e grava `messaging_opt_out` com
 * `ON CONFLICT (worker_id) DO UPDATE` = re-opt-out (mesma semântica que já
 * vivia inline em InboundWhatsAppController.handleOptOut e
 * PeriskopeWebhookController.handleOptOut — agora unificada aqui).
 *
 * Também encerra as réguas de comunicação abertas do worker (todas as R01–R04), com os passos pendentes cancelados.
 *
 * NÃO cobre o auto-bloqueio por falha de entrega (`undelivered_cap` /
 * `ON CONFLICT DO NOTHING`, TwilioWebhookController): política diferente
 * (não é pedido do worker, não deve sobrescrever um opt-in). Fica separado.
 */
export class RegisterOptOutUseCase {
  constructor(private readonly db: Pool) {}

  async execute(input: RegisterOptOutInput): Promise<RegisterOptOutResult> {
    const reason = input.reason ?? 'user_request';
    let workerId = input.workerId ?? null;
    let phone = input.phone ? input.phone.replace('whatsapp:', '').trim() : null;

    // Resolver o identificador que faltar.
    if (!workerId && phone) {
      const res = await this.db.query<{ id: string }>(
        `SELECT id FROM workers WHERE phone = $1 LIMIT 1`,
        [phone],
      );
      workerId = res.rows[0]?.id ?? null;
    } else if (workerId && !phone) {
      const res = await this.db.query<{ phone: string | null }>(
        `SELECT phone FROM workers WHERE id = $1 LIMIT 1`,
        [workerId],
      );
      phone = res.rows[0]?.phone ?? null;
    }

    // Sem worker conhecido = nada a suprimir (ex: telefone desconhecido).
    if (!workerId) {
      return { ok: false, workerId: null };
    }

    await this.db.query(
      `INSERT INTO messaging_opt_out (worker_id, phone, reason, source)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (worker_id)
       DO UPDATE SET opted_out_at = NOW(),
                     opted_in_at  = NULL,
                     reason       = EXCLUDED.reason,
                     source       = EXCLUDED.source`,
      [workerId, phone, reason, input.source],
    );

    // Régua de comunicação (spec 123): a baixa encerra NA HORA toda régua aberta do worker e cancela os passos pendentes,
    // em vez de cada passo sair SKIPPED/OPT_OUT até a sequência acabar sozinha. Task velha de passo cancelado é ignorada.
    await this.db.query(
      `WITH ended AS (
         UPDATE regua_instances SET ended_at = GREATEST(now(), started_at + interval '1 millisecond'), end_reason = 'STOPPED_BY_EVENT'
          WHERE worker_id = $1 AND ended_at IS NULL
         RETURNING id)
       UPDATE regua_steps SET status = 'CANCELLED' WHERE status = 'SCHEDULED' AND instance_id IN (SELECT id FROM ended)`,
      [workerId],
    );

    return { ok: true, workerId };
  }
}
