/**
 * prescreening-outbox-bridge.ts — ponte da outbox do servico ao monolito no e2e (spec 114, T033).
 *
 * Nao ha Pub/Sub local: esta ponte le a `outbox_event` REAL do servico (banco admin) e entrega cada evento ao
 * `POST /api/internal/prescreening/events` REAL do monolito, no envelope do push (`{ message: { data: base64(JSON) } }`).
 * Substitui so o transporte (a fila), nao o dado. O monolito e idempotente por `eventId`: entregar duas vezes e inofensivo.
 * O corpo do evento nunca e impresso.
 */
import { serviceSql } from './prescreening-stack-helper';

const MONOLITH_URL = process.env.MONOLITH_URL ?? 'http://localhost:8091';
const INTERNAL_SECRET = 'test-secret-for-e2e-only';

/**
 * Entrega os eventos ainda nao publicados; devolve quantos entregou. 0 onde se esperava evento = falha do teste.
 * `segurar`: tipos que ficam na outbox para a proxima chamada (ex.: `['ANALYZED']` abre o intervalo concluido -> veredito,
 * que no Pub/Sub real existe porque cada evento e entregue por conta propria).
 */
export async function flushOutbox(segurar: readonly string[] = []): Promise<number> {
  const fora = segurar.map((t) => `'${t.replace(/[^A-Z_]/g, '')}'`).join(',');
  const rows = serviceSql(
    `SELECT id, payload::text FROM prescreening.outbox_event
      WHERE published_at IS NULL${fora ? ` AND type NOT IN (${fora})` : ''} ORDER BY created_at, id`,
  );
  let delivered = 0;
  for (const [id, payload] of rows) {
    const res = await fetch(`${MONOLITH_URL}/api/internal/prescreening/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': INTERNAL_SECRET },
      body: JSON.stringify({ message: { data: Buffer.from(payload, 'utf8').toString('base64') } }),
    });
    const body = (await res.json().catch(() => ({}))) as { outcome?: string };
    if (res.status !== 200 || !body.outcome) throw new Error(`ponte: evento ${id} recusado (HTTP ${res.status})`);
    serviceSql(`UPDATE prescreening.outbox_event SET published_at = now() WHERE id = '${id}'`);
    delivered += 1;
  }
  return delivered;
}
