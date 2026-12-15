/**
 * Caracterização L3 (scheduler-service) — grupo VAGAS: BAIXA NO TALENTUM (1 rota; card #72, T283; spec 120 L6: DELETE publish-talentum saiu).
 *
 *   POST   /api/admin/vacancies/baja                      (dar baixa manual, uma ou em lote; nunca apaga)
 * *
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado.
 *
 * Efeito para fora (stub na porta): Talentum. O contêiner da API aponta `TALENTUM_API_BASE_URL` para o `TalentumV2Stub` que este teste
 * sobe no host (porta `TALENTUM_STUB_PORT`, default 9914). Prova de 0 chamada real: (1) o setup do jest bloqueia terceiro
 * (`scripts/rede-bloqueada-em-teste.cjs`); (2) o `calls` do stub lista exatamente o que o contêiner mandou (login + PUT), e o
 * `PUT .../pause` da baixa só chega por ele. Massa sintética (`crl3-bt-*`), sem texto clínico.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - baja: aceita vaga `ACTIVE` e `CLOSED` (200); só recusa a já baixada e a inexistente. Em lote, UMA recusa derruba o lote inteiro (409
 *     `BAJA_REFUSED`, nada é baixado) e `refused` lista só as recusadas (as vagas boas do lote não aparecem nem são baixadas).
 *   - baja: a pausa no Talentum é fire-and-forget DEPOIS do commit; o 200 não diz se o Talentum pausou.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';
import { TalentumV2Stub } from '../../src/modules/integration/infrastructure/__tests__/talentumV2Stub';

const TAG = `crl3-bt-${Date.now()}`;
const STUB_PORT = Number(process.env.TALENTUM_STUB_PORT ?? 9914);

describe('L3 · vagas — baja no Talentum, 1 rota (caracterização pela borda, Talentum stub)', () => {
  const api = clienteApi();
  const stub = new TalentumV2Stub();
  let fecharStub: () => Promise<void>;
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
    fecharStub = (await stub.serve(STUB_PORT)).close;
    pool = novoPool();
    admin = await staffAuth('crl3-bt-admin', 'admin');
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM job_posting_audit_log WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [vagas]);
    await pool.end();
    await fecharStub();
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

    it('com projeto no Talentum, o 200 vem ANTES da pausa e o stub recebe só `PUT .../pause` (nunca DELETE); sem projeto, o stub não é chamado', async () => {
      const projeto = `${TAG}-proj-baja`;
      stub.seed({ _id: projeto, name: 'proj baja', myRole: 'OWNER' });
      const comProjeto = await semearVaga('SEARCHING', projeto);
      const semProjeto = await semearVaga('SEARCHING');
      const antes = stub.calls.length;

      const res = await api.post(url, { vacancyIds: [semProjeto] }, h());
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 500));
      expect(stub.calls.length).toBe(antes);

      const res2 = await api.post(url, { vacancyIds: [comProjeto] }, h());
      expect(res2.status).toBe(200);
      const t0 = Date.now();
      while (stub.projects.get(projeto)!.status !== 'PAUSED' && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 300));
      expect(stub.projects.get(projeto)!.status).toBe('PAUSED');
      expect(stub.calls.filter((c) => c.method === 'DELETE')).toEqual([]);
      expect(stub.calls.some((c) => c.method === 'PUT' && c.path === `/projects/${projeto}/pause`)).toBe(true);
    });
  });
});
