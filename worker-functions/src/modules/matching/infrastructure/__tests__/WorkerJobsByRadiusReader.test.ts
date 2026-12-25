/**
 * WorkerJobsByRadiusReader — spec 077 C-37 (D661): SQL da lista de vagas por raio e mapeamento da linha.
 * Cliente `pg` falso (mesmo molde do WorkerItineraryReader.test); a prova contra o banco é o PREPARE e o curl em prd do PR.
 * Ids sintéticos.
 */
import {
  buildJobsByRadiusSql, isNewVacancy, NEW_VACANCY_DAYS, readJobsByRadius, readJobsByRadiusForHome, ZONE_SQL,
} from '../WorkerJobsByRadiusReader';
import { latestPrescreeningSessionCompletedSql } from '../prescreeningSessionSql';
import { vacancyEffectiveAgeRangeSql } from '@shared/sql/vacancyEffectiveFieldsSql';

const W = '11111111-1111-4111-8111-111111111111';
const JOB = '22222222-2222-4222-8222-222222222222';

function fakeClient(opts: { zone: boolean; rows?: Array<Record<string, unknown>> }) {
  const query = jest.fn(async (sql: string) => {
    if (sql === ZONE_SQL) return { rows: opts.zone ? [{ '?column?': 1 }] : [] };
    return { rows: opts.rows ?? [] };
  });
  return { query } as unknown as import('pg').PoolClient & { query: jest.Mock };
}

const ROW = {
  id: JOB, case_number: 1301, vacancy_number: 6309, title: 'CASO 1301', service: 'AT', neighborhood: null,
  city: 'Mar del Plata', state: 'Buenos Aires', schedule: [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }],
  worker_type: ['AT'], distance_km: '3.0', applied_at: null, already_applied: false, prescreening_completed: false,
};

describe('WorkerJobsByRadiusReader', () => {
  it('T-F2a-33 raio a partir da zona viva do prestador (ST_DWithin sobre geography, metros = km × 1000)', () => {
    const { sql, params } = buildJobsByRadiusSql(W, 15);
    expect(params).toEqual(['AR', W, 15]);
    expect(sql).toContain('JOIN worker_service_areas wsa ON wsa.worker_id = wk.id AND wsa.deleted_at IS NULL');
    expect(sql).toContain('WHERE wk.id = $2');
    expect(sql).toContain('JOIN patient_addresses pa ON pa.id = jp.patient_address_id');
    expect(sql).toContain('ST_DWithin(ST_SetSRID(ST_MakePoint(pa.lng::float8, pa.lat::float8), 4326)::geography, w.location, $3 * 1000)');
    expect(sql).toContain('ROUND((d.meters / 1000)::numeric, 1) AS distance_km');
  });

  it('T-F2a-33 ordena da mais perto para a mais longe', () => {
    expect(buildJobsByRadiusSql(W, 5).sql).toMatch(/ORDER BY d\.meters ASC, jp\.id ASC$/);
  });

  it('T-F2a-33 nunca o endereço exato: o SQL não lê texto de endereço e não projeta lat/lng', () => {
    const { sql } = buildJobsByRadiusSql(W, 100);
    for (const proibido of ['address_formatted', 'address_raw', 'complement', 'access_notes', 'logistics_corridor', 'address_line']) {
      expect(sql).not.toContain(proibido);
    }
    expect(sql).not.toMatch(/pa\.(lat|lng)\s+AS\b/i);
  });

  it('T-F2a-33 realm (D665, DT-20): mesmo realm pela peça testRealmSql; vaga de teste sem o filtro público, vaga real com ele', () => {
    const { sql } = buildJobsByRadiusSql(W, 10);
    expect(sql).toContain('COALESCE((SELECT w_realm_chk.is_test FROM workers w_realm_chk WHERE w_realm_chk.id = w.id), false)');
    expect(sql).toContain('AND (NOT (COALESCE(jp.is_test, false) = false) OR ((jp.deleted_at IS NULL');
    expect(sql).toContain("jp.social_short_links ? 'site'");
    expect(sql).toContain('jp.is_draft = false');
    expect(sql).toContain('jp.country = $1');
    expect(sql).toContain('jp.deleted_at IS NULL');
  });

  it('T-F2a-33 campos da vaga pela peça vacancyEffectiveFieldsSql (horário e profissões do serviço contratado)', () => {
    const { sql } = buildJobsByRadiusSql(W, 10);
    expect(sql).toContain('LEFT JOIN patient_contracted_services pcs_eff ON pcs_eff.id = jp.contracted_service_id');
    expect(sql).toContain('horario_do_servico(jp.contracted_service_id, CURRENT_DATE) ELSE jp.schedule END AS schedule');
    expect(sql).toContain("COALESCE(pcs_eff.required_professions, '{}'::text[]) ELSE jp.required_professions END AS worker_type");
  });

  it('T-F2a-33 sem zona viva → null e a lista não é consultada', async () => {
    const client = fakeClient({ zone: false });
    await expect(readJobsByRadius(client, { workerId: W, radiusKm: 10 })).resolves.toBeNull();
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query.mock.calls[0][1]).toEqual([W]);
  });

  it('T-F2a-33 mapeia a linha: distance_km número, worker_type nunca null, chaves fechadas (sem lat/lng nem texto de endereço)', async () => {
    const client = fakeClient({ zone: true, rows: [{ ...ROW, worker_type: null, lat: -37.97, lng: -57.55, address_formatted: 'x' }] });
    const out = await readJobsByRadius(client, { workerId: W, radiusKm: 5 });
    expect(out).toHaveLength(1);
    const item = (out as NonNullable<typeof out>)[0];
    expect(item.distance_km).toBe(3);
    expect(item.worker_type).toEqual([]);
    expect(Object.keys(item).sort()).toEqual(
      ['age_range_max', 'age_range_min', 'already_applied', 'applied_at', 'case_number', 'city', 'distance_km', 'id', 'is_new', 'neighborhood', 'prescreening_completed', 'published_at', 'schedule', 'service', 'state', 'title', 'vacancy_number', 'worker_type'].sort(),
    );
    expect(client.query.mock.calls[1][1]).toEqual(['AR', W, 5]);
  });

  it('T-F2a-34 already_applied derivado em leitura da candidatura DO PRÓPRIO prestador ($2), nunca gravado', () => {
    const { sql } = buildJobsByRadiusSql(W, 10);
    expect(sql).toContain(
      'EXISTS (SELECT 1 FROM worker_job_applications wja WHERE wja.worker_id = $2 AND wja.job_posting_id = jp.id) AS already_applied',
    );
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });

  it('077 applied_at: lido SÓ da candidatura do próprio prestador ($2) e da vaga da linha, sem escrita', () => {
    const { sql } = buildJobsByRadiusSql(W, 10);
    expect(sql).toContain(
      '(SELECT wja.applied_at FROM worker_job_applications wja WHERE wja.worker_id = $2 AND wja.job_posting_id = jp.id) AS applied_at',
    );
  });

  it('077 applied_at sai em ISO 8601 quando há candidatura e null quando não há (nunca data inventada)', async () => {
    const client = fakeClient({
      zone: true,
      rows: [
        { ...ROW, already_applied: true, applied_at: new Date('2026-11-10T15:30:00.000Z') },
        { ...ROW, applied_at: null },
        { ...ROW, applied_at: 'lixo' },
      ],
    });
    const out = (await readJobsByRadius(client, { workerId: W, radiusKm: 10 })) ?? [];
    expect(out.map((i) => i.applied_at)).toEqual(['2026-11-10T15:30:00.000Z', null, null]);
  });

  it('T-F2a-34 mapeia already_applied: true só quando o banco diz true', async () => {
    const client = fakeClient({ zone: true, rows: [{ ...ROW, already_applied: true }, { ...ROW, already_applied: null }] });
    const out = (await readJobsByRadius(client, { workerId: W, radiusKm: 10 })) ?? [];
    expect(out.map((i) => i.already_applied)).toEqual([true, false]);
  });

  it('prescreening_completed: sessão MAIS RECENTE do PRÓPRIO prestador ($2) e da vaga da linha, pelo fragmento compartilhado, sem escrita', () => {
    const { sql } = buildJobsByRadiusSql(W, 10);
    expect(sql).toContain(`${latestPrescreeningSessionCompletedSql('$2', 'jp.id')} AS prescreening_completed`);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });

  it('prescreening_completed: true só quando o banco diz true (null e ausente viram false)', async () => {
    const client = fakeClient({
      zone: true,
      rows: [{ ...ROW, prescreening_completed: true }, { ...ROW, prescreening_completed: null }, { ...ROW, prescreening_completed: undefined }],
    });
    const out = (await readJobsByRadius(client, { workerId: W, radiusKm: 10 })) ?? [];
    expect(out.map((i) => i.prescreening_completed)).toEqual([true, false, false]);
  });

  it('B1-T1 o SELECT lê published_at e a faixa etária efetiva pela peça única', () => {
    const { sql } = buildJobsByRadiusSql(W, 10);
    expect(sql).toContain('jp.published_at');
    expect(sql).toContain(vacancyEffectiveAgeRangeSql('jp'));
  });

  it('B1-T1 faixa: vaga manual usa as colunas; vaga com serviço usa a banda (ANY = sem faixa); a banda não sai', async () => {
    const manual = { ...ROW, age_range_min: 25, age_range_max: 40, effective_provider_age_band: null };
    const band = (b: string) => ({ ...ROW, age_range_min: null, age_range_max: null, effective_provider_age_band: b });
    const client = fakeClient({ zone: true, rows: [manual, band('AGE_30_45'), band('AGE_45_PLUS'), band('ANY'), ROW] });
    const out = (await readJobsByRadius(client, { workerId: W, radiusKm: 10 })) ?? [];
    expect(out.map((i) => [i.age_range_min, i.age_range_max])).toEqual([[25, 40], [30, 44], [45, null], [null, null], [null, null]]);
    for (const item of out) expect(item).not.toHaveProperty('effective_provider_age_band');
  });

  it('B1-T1 published_at sai em ISO 8601; nulo ou inválido = null', async () => {
    const client = fakeClient({
      zone: true,
      rows: [{ ...ROW, published_at: new Date('2026-11-01T12:00:00.000Z') }, { ...ROW, published_at: null }, { ...ROW, published_at: 'x' }],
    });
    const out = (await readJobsByRadius(client, { workerId: W, radiusKm: 10 })) ?? [];
    expect(out.map((i) => i.published_at)).toEqual(['2026-11-01T12:00:00.000Z', null, null]);
  });

  const NOW = new Date('2026-11-10T12:00:00.000Z');
  const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
  const ago = (ms: number) => new Date(NOW.getTime() - ms);

  it.each([
    ['publicada agora', ago(0).toISOString(), true],
    ['7 dias menos 1 ms', ago(WINDOW_MS - 1).toISOString(), true],
    ['exatamente 7 dias', ago(WINDOW_MS).toISOString(), false],
    ['data no futuro', ago(-1000).toISOString(), true],
    ['sem data', null, null],
  ])('B1-T13 selo Nueva (D1040): %s → %p', (_case, publishedAt, expected) => {
    expect(NEW_VACANCY_DAYS).toBe(7);
    expect(isNewVacancy(publishedAt, NOW)).toBe(expected);
  });

  it('B1-T13 is_new sai pronto nas duas leituras (lista e view=home), com o mesmo now para todas as linhas', async () => {
    const rows = [{ ...ROW, published_at: ago(WINDOW_MS - 1) }, { ...ROW, published_at: ago(WINDOW_MS) }, { ...ROW, published_at: null }];
    const list = await readJobsByRadius(fakeClient({ zone: true, rows }), { workerId: W, radiusKm: 10 }, NOW);
    const home = await readJobsByRadiusForHome(
      fakeClient({ zone: true, rows }),
      { workerId: W, radiusKm: 10, profile: { hasAvailability: false, occupation: null } },
      NOW,
    );
    expect((list ?? []).map((i) => i.is_new)).toEqual([true, false, null]);
    expect(home.map((i) => i.is_new)).toEqual([true, false, null]);
  });
});
