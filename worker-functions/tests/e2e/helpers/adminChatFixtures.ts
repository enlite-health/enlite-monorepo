/** Fixtures shared by the spec 134 e2e suites: the admin chat routes mounted with the permission engine, and their rows. */
import { type Pool } from 'pg';
import type { ChatRosterController } from '../../../src/modules/chat-group/interfaces/ChatRosterController';
import { grupoComCelulas, montarAppDeFamilia, TENANT_E2E, type AppDeFamilia } from './permissionFamilyHarness';

/** Dynamic imports: the environment has to be set before the first import of `src/`. */
export async function mountAdminChat(roster?: ChatRosterController): Promise<AppDeFamilia> {
  const { createAdminChatRoutes } = await import('../../../src/modules/chat-group/interfaces/adminChatRoutes');
  const { ChatCaseLabelsController } = await import('../../../src/modules/chat-group/interfaces/ChatCaseLabelsController');
  return montarAppDeFamilia({
    enforcedRoutes: 'admin.patients',
    montarRotas: ({ app, auth, permissions }) => app.use('/api/admin', createAdminChatRoutes(new ChatCaseLabelsController(), auth, permissions, roster)),
  });
}

/** An active staff account in a permission group of its own, holding exactly `cells` in `countries`. */
export async function insertStaffWithCells(
  pool: Pool,
  staff: { uid: string; display: string; cells: Array<[string, string]>; countries: Array<'AR' | 'BR'> },
): Promise<void> {
  await pool.query(
    `INSERT INTO users (firebase_uid, email, display_name, role, status, is_active, tenant_id) VALUES ($1, $2, $3, 'admin', 'ACTIVE', true, $4)`,
    [staff.uid, `${staff.uid}@e2e.local`, staff.display, TENANT_E2E],
  );
  await grupoComCelulas(pool, { nome: staff.uid, uid: staff.uid, celulas: staff.cells, paises: staff.countries });
}

/** The person root of a login; answers its id. */
export async function insertPerson(pool: Pool, uid: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(`INSERT INTO iam.person DEFAULT VALUES RETURNING id`);
  await pool.query(`INSERT INTO iam.person_login (provider, uid, person_id) VALUES ('firebase', $1, $2)`, [uid, rows[0].id]);
  return rows[0].id;
}

/** One weekly slot of an itinerary; answers its id. */
export async function insertSlot(pool: Pool, serviceId: string, weekday: number, startTime: string, minutes: number): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
     VALUES ($1, $2, $3, $4, '[2026-01-01,)'::daterange, 'qa134', 'qa134') RETURNING id`,
    [serviceId, weekday, startTime, minutes],
  );
  return rows[0].id;
}
