/**
 * seedMensageria — massa SINTÉTICA mínima das caracterizações do notification-service (card #72, T283): template, prestador com
 * canal de mensageria, linha de outbox, log de disparo e opt-out. Sem PII (telefone 5491100…, nome genérico), sem texto clínico.
 * Prestador/template/outbox ficam limpos pelo TRUNCATE do `setup.ts` a cada arquivo; `limparMensageria` cobre o fim do arquivo.
 */
import type { Pool } from 'pg';

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

export async function seedTemplate(pool: Pool, slug: string, body = 'Hola {{worker_name}}, tenemos una novedad para vos.'): Promise<void> {
  await pool.query(
    `INSERT INTO message_templates (slug, name, body, category, is_active) VALUES ($1, 'crl4', $2, 'vacancy', true)
     ON CONFLICT (slug) DO UPDATE SET is_active = true, body = EXCLUDED.body`,
    [slug, body],
  );
}

export interface SeedPrestador {
  canal?: 'periskope' | 'twilio';
  phone?: string | null;
  isTest?: boolean;
}

/** Prestador mínimo; `tag` torna e-mail/auth_uid únicos. Telefone default `+549110` + 7 dígitos derivados do tag. */
export async function seedPrestador(pool: Pool, tag: string, o: SeedPrestador = {}): Promise<{ id: string; phone: string | null }> {
  const n = Math.abs([...tag].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)) % 10_000_000;
  const phone = o.phone === undefined ? `+549110${String(n).padStart(7, '0')}` : o.phone;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, phone, status, country, occupation, messaging_channel, is_test,
       first_name_encrypted, last_name_encrypted, created_at, updated_at)
     VALUES ($1, $2, $3, 'REGISTERED', 'AR', 'AT', $4, $5, $6, $7, NOW(), NOW()) RETURNING id`,
    [`crl4-${tag}`, `crl4.${tag}@test.local`, phone, o.canal ?? 'periskope', o.isTest ?? false, b64('Prestador'), b64('Teste')],
  );
  return { id: rows[0].id, phone };
}

export async function seedOutbox(
  pool: Pool,
  o: { workerId: string | null; slug: string; status?: string; twilioSid?: string | null; createdAgo?: string },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO messaging_outbox (worker_id, template_slug, variables, status, twilio_sid, created_at)
     VALUES ($1, $2, $3::jsonb, $4, $5, NOW() - $6::interval) RETURNING id`,
    [o.workerId, o.slug, JSON.stringify({ worker_name: 'Prestador' }), o.status ?? 'pending', o.twilioSid ?? null, o.createdAgo ?? '0 seconds'],
  );
  return rows[0].id;
}

export async function seedLogDisparo(pool: Pool, o: { workerId: string | null; slug: string; twilioSid: string; status?: 'sent' | 'error' }): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO whatsapp_bulk_dispatch_logs (worker_id, triggered_by, phone, template_slug, status, twilio_sid, source)
     VALUES ($1, 'crl4', NULL, $2, $3, $4, 'individual') RETURNING id`,
    [o.workerId, o.slug, o.status ?? 'sent', o.twilioSid],
  );
  return rows[0].id;
}

export async function seedOptOut(pool: Pool, workerId: string, phone: string): Promise<void> {
  await pool.query(
    `INSERT INTO messaging_opt_out (worker_id, phone, reason, source) VALUES ($1, $2, 'user_request', 'crl4')
     ON CONFLICT (worker_id) DO NOTHING`,
    [workerId, phone],
  );
}

export async function limparMensageria(pool: Pool): Promise<void> {
  await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE triggered_by = 'crl4'`);
  await pool.query(`DELETE FROM messaging_outbox WHERE template_slug LIKE 'crl4_%'`);
  await pool.query(`DELETE FROM message_templates WHERE slug LIKE 'crl4_%'`);
  await pool.query(`DELETE FROM messaging_opt_out WHERE source = 'crl4' OR worker_id IN (SELECT id FROM workers WHERE auth_uid LIKE 'crl4-%')`);
  await pool.query(`DELETE FROM workers WHERE auth_uid LIKE 'crl4-%'`);
}
