/**
 * Caracterização L3a (scheduler-service) — grupo DASHBOARD DO RECRUTAMENTO (2 rotas; T280 nº 54, 55; card #72, T283).
 *
 *   54 GET /api/admin/dashboard/conversion-by-channel        55 GET /api/admin/dashboard/coordinator-capacity
 *
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado. Efeito para fora: NENHUM (só leitura de
 * `coordinators`, `coordinator_weekly_schedules`, `job_postings`, `encuadres`).
 *
 * As duas listas são GLOBAIS (todo o banco, recortado só pelo país do ator): a massa deste arquivo usa nomes/canais com prefixo
 * `crl3a-` e as asserções procuram a PRÓPRIA linha, nunca contam o total do endpoint.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 55 devolve TODOS os coordenadores (`FROM coordinators c`, sem `WHERE` de país/ativo): só as contagens (`activeCases`, `totalCases`,
 *     `encuadresThisWeek`, `conversionRate`) são recortadas pelo país; um coordenador `is_active = false` continua na lista.
 *   - 54 e 55 não têm `untilEnforced`: com o engine ABAC desligado (stack de teste) QUALQUER staff lê (inclusive `recruiter`);
 *     só falta de token dá 401.
 *   - 54 agrupa encuadres sem canal (`import_source_audit` NULL) sob o texto 'Desconocido'.
 *   - `conversionRate` = SELECCIONADO / attended (não / total), e é `null` quando ninguém compareceu.
 *   - 55: `weeklyHours` e `conversionRate` usam `row.x ? parseFloat(row.x) : null`, então 0 horas semanais e taxa 0 sairiam `null` (lido do código; este
 *     arquivo só exercita o `null` por ausência de agenda/comparecimento, não o 0 literal).
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';

const TAG = `crl3a-dash-${Date.now()}`;

describe('L3a · dashboard do recrutamento — 2 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  const vagas: string[] = [];
  const coords: string[] = [];

  async function semearVaga(opts: { coordinatorId?: string; covered?: boolean; country?: string } = {}): Promise<string> {
    const vn = (await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn")).rows[0].vn;
    const caso = 89000 + parseInt(vn, 10);
    const id = (
      await pool.query<{ id: string }>(
        `INSERT INTO job_postings (vacancy_number, case_number, title, status, country, coordinator_id, is_covered)
         VALUES ($1, $2, $3, 'SEARCHING', $4, $5, $6) RETURNING id`,
        [vn, caso, `${TAG} CASO ${caso}`, opts.country ?? 'AR', opts.coordinatorId ?? null, opts.covered ?? false],
      )
    ).rows[0].id;
    vagas.push(id);
    return id;
  }

  async function semearEncuadre(vagaId: string, resultado: string, attended: boolean, canal: string | null, dataEntrevista?: string): Promise<void> {
    await pool.query(
      `INSERT INTO encuadres (id, job_posting_id, resultado, attended, import_source_audit, interview_date)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE))`,
      [randomUUID(), vagaId, resultado, attended, canal, dataEntrevista ?? null],
    );
  }

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl3a-dash-admin', 'admin');
    recruiter = await staffAuth('crl3a-dash-recruiter', 'recruiter');
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM encuadres WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM coordinator_weekly_schedules WHERE coordinator_id = ANY($1)`, [coords]);
    await pool.query(`DELETE FROM coordinators WHERE id = ANY($1)`, [coords]);
    await pool.end();
  });

  describe('T280 #54 — GET /api/admin/dashboard/conversion-by-channel', () => {
    const URL = '/api/admin/dashboard/conversion-by-channel';

    it('401 sem token', async () => {
      expect((await api.get(URL)).status).toBe(401);
    });

    it('200 { success, data[] }: por canal, total/selected/attended/conversionRate = SELECCIONADO ÷ attended (3 casas); ordenado por total DESC', async () => {
      const canalA = `${TAG}-A`;
      const canalB = `${TAG}-B`;
      const vaga = await semearVaga();
      await semearEncuadre(vaga, 'SELECCIONADO', true, canalA);
      await semearEncuadre(vaga, 'RECHAZADO', true, canalA);
      await semearEncuadre(vaga, 'PENDIENTE', false, canalA);
      await semearEncuadre(vaga, 'SELECCIONADO', true, canalA);
      await semearEncuadre(vaga, 'PENDIENTE', false, canalB);

      const res = await api.get(URL, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const linhas = res.data.data as Array<Record<string, unknown>>;
      const a = linhas.find((l) => l.channel === canalA);
      const b = linhas.find((l) => l.channel === canalB);
      expect(a).toEqual({ channel: canalA, total: 4, selected: 2, attended: 3, conversionRate: 0.667 });
      // ninguém compareceu → NULLIF(attended,0) → null, não 0
      expect(b).toEqual({ channel: canalB, total: 1, selected: 0, attended: 0, conversionRate: null });
      const totais = linhas.map((l) => l.total as number);
      expect(totais).toEqual([...totais].sort((x, y) => y - x));
      expect(linhas.indexOf(a!)).toBeLessThan(linhas.indexOf(b!));
    });

    it('canal NULL vira "Desconocido" (e encuadre de vaga BR entra: o ator do e2e tem AR+BR)', async () => {
      const vagaBr = await semearVaga({ country: 'BR' });
      const antes = ((await api.get(URL, { headers: admin.headers })).data.data as Array<{ channel: string; total: number }>).find((l) => l.channel === 'Desconocido');
      await semearEncuadre(vagaBr, 'SELECCIONADO', true, null);
      const res = await api.get(URL, { headers: admin.headers });
      const depois = (res.data.data as Array<{ channel: string; total: number }>).find((l) => l.channel === 'Desconocido');
      expect(depois).toBeDefined();
      expect(depois!.total).toBe((antes?.total ?? 0) + 1);
    });

    it('LISTA: recruiter também lê (200) — a rota não tem untilEnforced nem checagem de papel com o engine desligado', async () => {
      const res = await api.get(URL, { headers: recruiter.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
    });
  });

  describe('T280 #55 — GET /api/admin/dashboard/coordinator-capacity', () => {
    const URL = '/api/admin/dashboard/coordinator-capacity';

    it('401 sem token', async () => {
      expect((await api.get(URL)).status).toBe(401);
    });

    it('200: horas da última agenda, casos ativos × total, encuadres da semana e taxa de conversão; id/name/weeklyHours/activeCases/encuadresThisWeek/conversionRate/totalCases', async () => {
      const nome = `${TAG}-coord-1`;
      const coordId = (await pool.query<{ id: string }>(`INSERT INTO coordinators (name) VALUES ($1) RETURNING id`, [nome])).rows[0].id;
      coords.push(coordId);
      // duas agendas: vale a de to_date mais recente (30h), não a mais antiga (10h)
      await pool.query(
        `INSERT INTO coordinator_weekly_schedules (coordinator_id, coordinator_name, from_date, to_date, weekly_hours)
         VALUES ($1, $2, '2025-01-01', '2025-06-30', 10), ($1, $2, '2025-07-01', '2099-12-31', 30)`,
        [coordId, nome],
      );
      const aberta = await semearVaga({ coordinatorId: coordId });
      await semearVaga({ coordinatorId: coordId, covered: true });
      await semearEncuadre(aberta, 'SELECCIONADO', true, `${TAG}-cap`);
      await semearEncuadre(aberta, 'RECHAZADO', true, `${TAG}-cap`);
      await semearEncuadre(aberta, 'PENDIENTE', true, `${TAG}-cap`, '2020-01-01'); // fora da semana corrente

      const res = await api.get(URL, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const linha = (res.data.data as Array<Record<string, unknown>>).find((c) => c.name === nome);
      expect(linha).toEqual({
        id: coordId,
        name: nome,
        weeklyHours: 30,
        activeCases: 1,
        encuadresThisWeek: 2,
        // 1 SELECCIONADO ÷ 3 compareceram (o encuadre de 2020 também conta no denominador: não há filtro de semana na taxa)
        conversionRate: 0.3333333333333333,
        totalCases: 2,
      });
    });

    it('LISTA: coordenador SEM agenda, SEM vagas e INATIVO continua na lista, com weeklyHours/conversionRate null e contagens 0', async () => {
      const nome = `${TAG}-coord-vazio`;
      const coordId = (await pool.query<{ id: string }>(`INSERT INTO coordinators (name, is_active) VALUES ($1, false) RETURNING id`, [nome])).rows[0].id;
      coords.push(coordId);
      const res = await api.get(URL, { headers: admin.headers });
      const linha = (res.data.data as Array<Record<string, unknown>>).find((c) => c.name === nome);
      expect(linha).toEqual({ id: coordId, name: nome, weeklyHours: null, activeCases: 0, encuadresThisWeek: 0, conversionRate: null, totalCases: 0 });
    });

    it('lista ordenada por nome', async () => {
      const res = await api.get(URL, { headers: admin.headers });
      const nomes = (res.data.data as Array<{ name: string }>).map((c) => c.name);
      // ordenação é do banco (`ORDER BY c.name`, collation do Postgres): afirmamos só que os dois coordenadores da massa saem na ordem do nome
      const i1 = nomes.indexOf(`${TAG}-coord-1`);
      const i2 = nomes.indexOf(`${TAG}-coord-vazio`);
      expect(i1).toBeGreaterThanOrEqual(0);
      expect(i1).toBeLessThan(i2);
    });

    it('LISTA: recruiter também lê (200)', async () => {
      const res = await api.get(URL, { headers: recruiter.headers });
      expect(res.status).toBe(200);
    });
  });
});
