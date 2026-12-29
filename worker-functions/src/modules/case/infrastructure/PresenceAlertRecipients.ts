import type { Pool } from 'pg';
import { ENLITE_TENANT_ID } from '@modules/identity/permissions';
import { actorEffectiveCountries } from '@modules/identity/application/resolveCountryScope';
import type { AlertRecipient, AlertRecipientResolver } from '../application/ports/CoordinationAlertPorts';

/**
 * A consulta comum dos resolvedores de destinatário do alerta à coordenação: staff ATIVO, células efetivas e Acesso Master, depois o filtro
 * `canReceive` (que cada resolvedor escreve com o literal `cells.includes('x:y')`, para o scanner do catálogo enxergar o consumidor da célula)
 * OU Master (assim nunca há zero destinatários por falta de grupo; `includeMaster: false` desliga isso). `cells = null` vira `[]` aqui só para o filtro: nunca libera nada.
 * Nenhum grupo é criado nem movido. Países por `actorEffectiveCountries`; quem não tem país efetivo fica de fora.
 */
export async function resolveAlertRecipients(
  db: Pool,
  canReceive: (cells: readonly string[]) => boolean,
  { includeMaster = true }: { includeMaster?: boolean } = {},
): Promise<AlertRecipient[]> {
  const staff = await db.query<{ uid: string; email: string | null; cells: string[] | null; master: boolean | null }>(
    `SELECT u.firebase_uid AS uid, u.email,
            iam.effective_permissions(u.firebase_uid, $1::uuid) AS cells,
            iam.is_master_member(u.firebase_uid) AS master
       FROM users u
      WHERE u.status = 'ACTIVE' AND u.is_active IS NOT FALSE
      ORDER BY u.firebase_uid`,
    [ENLITE_TENANT_ID],
  );
  const out: AlertRecipient[] = [];
  for (const s of staff.rows) {
    if (!(canReceive(s.cells ?? []) || (includeMaster && s.master === true))) continue;
    const countries = await actorEffectiveCountries(db, s.uid);
    if (countries.length === 0) continue;
    out.push({ uid: s.uid, email: s.email, countries: [...countries] });
  }
  return out;
}

/**
 * Quem recebe o alerta de presença (emenda 077 §5.4 [CTO 4]): staff ATIVO com a célula `presence_alert:receive` (só deste alerta) OU membro vivo
 * do Acesso Master (`iam.is_master_member`). NÃO usa `patient_itinerary:update` (é do recrutamento, "Sin cubrir"). Filtro em TS por
 * `cells.includes(...)` (molde `UncoveredAlertRecipients`). Dar a célula à Coordinación Clínica é ato da operação.
 */
export class PresenceAlertRecipients implements AlertRecipientResolver {
  constructor(private readonly db: Pool) {}

  resolve(): Promise<AlertRecipient[]> {
    return resolveAlertRecipients(this.db, (cells) => cells.includes('presence_alert:receive')); // `cells.includes('x:y')` literal: o scanner do catálogo reconhece este formato
  }
}
