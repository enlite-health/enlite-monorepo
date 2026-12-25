/**
 * Caracterização L3 (scheduler-service) — grupo VAGAS: BAIXA NO TALENTUM (1 rota; card #72, T283; spec 120 L6: despublicar saiu).
 *
 *   POST   /api/admin/vacancies/baja                      (dar baixa manual, uma ou em lote; nunca apaga)
 * *
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado.
 *
 * Sem efeito para fora: a Talentum foi desligada (spec 120), a baixa só limpa o marcador legado. O setup do jest bloqueia terceiro
 * (`scripts/rede-bloqueada-em-teste.cjs`). Massa sintética (`crl3-bt-*`), sem texto clínico.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - baja: aceita vaga `ACTIVE` e `CLOSED` (200); só recusa a já baixada e a inexistente. Em lote, UMA recusa derruba o lote inteiro (409
 *     `BAJA_REFUSED`, nada é baixado) e `refused` lista só as recusadas (as vagas boas do lote não aparecem nem são baixadas).
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const TAG = `crl3-bt-${Date.now()}`;

describe('L3 · vagas — baja no Talentum, 1 rota (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  const vagas: string[] = [];
  let seq = 0;

  async function semearVaga(status: string, projectId: string | null = null): Promise<string> {
    const vn = (await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn")).rows[0].vn;
    const caso = 96000 + parseInt(vn, 10);
    const id = (
      await pool.query<{ id: string }>(
        `INSERT INTO job_postings (vacancy_number, case_number, title, status, country, is_draft, is_test, talentum_project_id,
                                   talentum_public_id, talentum_slug, talentum_whatsapp_url, talentum_published_at)
         VALUES ($1, $2, $3, $4, 'AR', false, true, $5::text, $6, $7, $8, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END) RETURNING id`,
        [vn, caso, `${TAG} CASO ${caso}-${++seq}`, status, projectId, projectId ? randomUUID() : null, projectId ? `slug-${projectId}` : null, projectId ? `https://wa.example.test/${projectId}` : null],
      )
    ).rows[0].id;
    vagas.push(id);
    return id;
  }
  const lerVaga = async (id: string) =>
    (await pool.query(`SELECT status, status_before_baja, baja_reason, talentum_project_id, talentum_public_id, talentum_slug, talentum_whatsapp_url, talentum_published_at FROM job_postings WHERE id = $1`, [id])).rows[0];
  const auditoria = async (id: string, tipo: string): Promise<number> =>
    (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM job_posting_audit_log WHERE job_posting_id = $1 AND event_type = $2`, [id, tipo])).rows[0].n;

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl3-bt-admin', 'admin');
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM job_posting_audit_log WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [vagas]);
    await pool.end();
  });

  describe('POST /api/admin/vacancies/baja', () => {
    const url = '/api/admin/vacancies/baja';
    const h = () => ({ headers: admin.headers });

    it('200 `{ success, data: { baixadas: [{ vacancyId, statusBefore }] } }`: grava DE_BAJA + status_before_baja + baja_reason MANUAL e UMA linha de auditoria STATUS_CHANGED', async () => {
      const id = await semearVaga('SEARCHING');
      const res = await api.post(url, { vacancyIds: [id] }, h());

      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { baixadas: [{ vacancyId: id, statusBefore: 'SEARCHING' }] } });
      expect(await lerVaga(id)).toMatchObject({ status: 'DE_BAJA', status_before_baja: 'SEARCHING', baja_reason: 'MANUAL' });
      expect(await auditoria(id, 'STATUS_CHANGED')).toBe(1);
    });

    it('200 em lote: baixa todas as vagas boas de uma vez e devolve o status de antes de cada uma (LISTA: ACTIVE e CLOSED também são baixadas)', async () => {
      const a = await semearVaga('ACTIVE');
      const b = await semearVaga('CLOSED');
      const res = await api.post(url, { vacancyIds: [a, b] }, h());

      expect(res.status).toBe(200);
      expect(res.data.data.baixadas).toHaveLength(2);
      expect(res.data.data.baixadas).toEqual(expect.arrayContaining([{ vacancyId: a, statusBefore: 'ACTIVE' }, { vacancyId: b, statusBefore: 'CLOSED' }]));
      expect((await lerVaga(a)).status).toBe('DE_BAJA');
      expect((await lerVaga(b)).status).toBe('DE_BAJA');
    });

    it('409 BAJA_REFUSED para vaga já baixada: corpo `{ success:false, code, error, refused:[{ vacancyId, code, messages:{ es, pt-BR } }] }` e nada muda', async () => {
      const id = await semearVaga('DE_BAJA');
      const antes = await auditoria(id, 'STATUS_CHANGED');
      const res = await api.post(url, { vacancyIds: [id] }, h());

      expect(res.status).toBe(409);
      expect(Object.keys(res.data).sort()).toEqual(['code', 'error', 'refused', 'success']);
      expect(res.data).toMatchObject({ success: false, code: 'BAJA_REFUSED' });
      expect(res.data.refused).toEqual([
        { vacancyId: id, code: 'VACANCY_ALREADY_DE_BAJA', messages: { es: 'La vacante ya está dada de baja.', 'pt-BR': 'A vaga já está dada de baixa.' } },
      ]);
      expect(await auditoria(id, 'STATUS_CHANGED')).toBe(antes);
    });

    it('LISTA: UMA vaga recusada derruba o lote inteiro (409, nada baixado); a inexistente vem como VACANCY_NOT_FOUND', async () => {
      const boa = await semearVaga('SEARCHING');
      const res = await api.post(url, { vacancyIds: [boa, UUID_INEXISTENTE] }, h());

      expect(res.status).toBe(409);
      expect(res.data.refused).toEqual([
        { vacancyId: UUID_INEXISTENTE, code: 'VACANCY_NOT_FOUND', messages: { es: 'Vacante no encontrada.', 'pt-BR': 'Vaga não encontrada.' } },
      ]);
      expect((await lerVaga(boa)).status).toBe('SEARCHING');
      expect(await auditoria(boa, 'STATUS_CHANGED')).toBe(0);
    });

    it('400 `vacancyIds deve ter de 1 a 200 UUIDs` (sem escrita): vazio, 201 itens, id que não é UUID, corpo sem o campo', async () => {
      const boa = await semearVaga('SEARCHING');
      const corpos = [{ vacancyIds: [] }, { vacancyIds: Array.from({ length: 201 }, () => randomUUID()) }, { vacancyIds: [boa, 'nao-e-uuid'] }, {}];
      for (const corpo of corpos) {
        const res = await api.post(url, corpo, h());
        expect(res.status).toBe(400);
        expect(res.data.success).toBe(false);
        expect(res.data.error).toBe('vacancyIds deve ter de 1 a 200 UUIDs');
        expect(res.data.details).toHaveProperty('vacancyIds');
      }
      expect((await lerVaga(boa)).status).toBe('SEARCHING');
    });

    it('401 sem token', async () => {
      const id = await semearVaga('SEARCHING');
      const res = await api.post(url, { vacancyIds: [id] });
      expect(res.status).toBe(401);
      expect((await lerVaga(id)).status).toBe('SEARCHING');
    });

    it('com projeto legado da Talentum, a baixa dá 200, só limpa o marcador `talentum_pause_state` e mantém o `talentum_project_id` (nenhuma chamada à Talentum)', async () => {
      const comProjeto = await semearVaga('SEARCHING', `${TAG}-proj-baja`);
      await pool.query(`UPDATE job_postings SET talentum_pause_state = 'PAUSED' WHERE id = $1`, [comProjeto]);

      const res = await api.post(url, { vacancyIds: [comProjeto] }, h());
      expect(res.status).toBe(200);

      const row = (await pool.query<{ talentum_pause_state: string | null; talentum_project_id: string | null }>(
        `SELECT talentum_pause_state, talentum_project_id FROM job_postings WHERE id = $1`, [comProjeto],
      )).rows[0];
      expect(row.talentum_pause_state).toBeNull();
      expect(row.talentum_project_id).toBe(`${TAG}-proj-baja`);
    });
  });
});
