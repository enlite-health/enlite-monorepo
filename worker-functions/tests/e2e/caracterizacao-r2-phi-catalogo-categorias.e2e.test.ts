/**
 * Caracterização R2 (phi) — CATÁLOGO TERAPÊUTICO × CATEGORIAS CID-11, 3 rotas (T280 nº 284, 298, 299; card #72, T283).
 *
 *   298 GET    /api/admin/therapeutic-catalogs/specific-objectives/:itemId/categories        (staff; `catalog_therapeutic_objectives:read`)
 *   299 POST   /api/admin/therapeutic-catalogs/specific-objectives/:itemId/categories        (admin; `…objectives:update`, `untilEnforced: admin`)
 *   284 DELETE /api/admin/therapeutic-catalogs/activities/:itemId/categories/:code           (admin; `…activities:update`, `untilEnforced: admin`)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o phi-service passar no mesmo teste: status, corpo, efeito no banco.
 * HTTP real contra a API da stack de teste (token mock de staff com país AR), Postgres real, nenhum mock de dado. Só DADO DE CATÁLOGO:
 * o release CID-11 `CRR2-FIX` (promovido como corrente e restaurado no fim, sob advisory lock) com 3 categorias sintéticas `ZR21/22/23`
 * e objetivos/atividades `crr2-*` (`semearCatalogoCid`). Nenhum dado de paciente, nenhum texto clínico livre.
 *
 * Efeitos para fora: NENHUM. As três rotas só leem/escrevem `therapeutic_*_icd_categories` e leem `terminology.icd_entities`.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - `GET …/:itemId/categories` com UUID INEXISTENTE responde 200 `{ total: 0, items: [] }` (não 404); o `title` vem `null` quando a
 *     categoria ligada não existe no release corrente (vínculo órfão de release antigo continua listado).
 *   - `DELETE` de vínculo inexistente (atividade/categoria desconhecidas) responde 200 `{ removed: false }` — idempotente, nunca 404.
 *   - O `:code` do DELETE não é validado pela forma de categoria na rota (só tamanho 1..20): lixo (`zr2`) responde 422 vindo do domínio, enquanto
 *     `:itemId` não-UUID é 400 — dois status diferentes para "parâmetro inválido".
 *   - `POST` aceita objetivo INATIVO (201) e grava `created_by` com o uid do ator.
 */
import { Pool } from 'pg';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';
import { headersPrestador } from './helpers/caracterizacaoL5';
import { semearCatalogoCid, type CatalogoCid } from './helpers/ptiCatalogoCidSeed';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';

const api = clienteApi();
const BASE = '/api/admin/therapeutic-catalogs';

describe('R2 · phi · catálogo terapêutico × categorias CID — rotas 284, 298, 299 (caracterização pela borda)', () => {
  let pool: Pool;
  let cat: CatalogoCid;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  const prestador = headersPrestador('crr2-prestador');

  const vinculosObjetivo = async (objetivo: string): Promise<string[]> =>
    (await pool.query(`SELECT category_code FROM therapeutic_objective_icd_categories WHERE objective_id = $1 ORDER BY category_code`, [objetivo])).rows.map((r) => r.category_code);
  const vinculosAtividade = async (atividade: string): Promise<string[]> =>
    (await pool.query(`SELECT category_code FROM therapeutic_activity_icd_categories WHERE activity_id = $1 ORDER BY category_code`, [atividade])).rows.map((r) => r.category_code);

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    cat = await semearCatalogoCid(pool, { tag: 'CRR2', sufixo: 'R2', prefixo: 'crr2-' });
    admin = await staffAuth('crr2-adm-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crr2-adm-rec', 'recruiter', 'AR');
  });
  afterAll(async () => {
    try { await cat?.limpar(); } finally { await cat?.restaurar(); await pool.end(); }
  });

  describe('298 GET specific-objectives/:itemId/categories', () => {
    it('staff (admin e recrutadora): 200 `{ total, items: [{ code, title, activityLinks }] }` com o título do release corrente e a contagem de vínculos das atividades', async () => {
      const rota = `${BASE}/specific-objectives/${cat.objetivos.a}/categories`;
      for (const quem of [admin, recrutadora]) {
        const r = await api.get(rota, quem);
        expect([r.status, r.data]).toEqual([200, { success: true, data: { total: 1, items: [{ code: cat.categorias.tea, title: 'Trastorno del espectro autista', activityLinks: 1 }] } }]);
      }
    });

    it('LISTA: objetivo sem vínculo e UUID inexistente respondem 200 `{ total: 0, items: [] }` (nunca 404); vínculo órfão de release antigo lista `title: null` e a ordem é `sort_order` nulo por último, depois o código', async () => {
      const vazio = await api.get(`${BASE}/specific-objectives/${UUID_INEXISTENTE}/categories`, admin);
      expect([vazio.status, vazio.data]).toEqual([200, { success: true, data: { total: 0, items: [] } }]);
      await pool.query(`INSERT INTO therapeutic_objective_icd_categories (objective_id, category_code, sort_order, created_by) VALUES ($1, 'ZR99', NULL, 'crr2'), ($1, 'ZR98', 1, 'crr2')`, [cat.objetivos.epi]);
      const r = await api.get(`${BASE}/specific-objectives/${cat.objetivos.epi}/categories`, admin);
      expect(r.status).toBe(200);
      expect(r.data.data.items).toEqual([
        { code: 'ZR98', title: null, activityLinks: 0 },
        { code: cat.categorias.epi, title: 'Epilepsia', activityLinks: 1 },
        { code: 'ZR99', title: null, activityLinks: 0 },
      ]);
      await pool.query(`DELETE FROM therapeutic_objective_icd_categories WHERE objective_id = $1 AND category_code IN ('ZR98','ZR99')`, [cat.objetivos.epi]);
    });

    it('400 `Invalid params` para `:itemId` fora de UUID; prestador 403 `Staff access required`; sem token 401', async () => {
      const ruim = await api.get(`${BASE}/specific-objectives/nao-e-uuid/categories`, admin);
      expect([ruim.status, ruim.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      const prest = await api.get(`${BASE}/specific-objectives/${cat.objetivos.a}/categories`, prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.get(`${BASE}/specific-objectives/${cat.objetivos.a}/categories`)).status).toBe(401);
    });
  });

  describe('299 POST specific-objectives/:itemId/categories', () => {
    it('admin: 201 `{ data: { code, title } }`, grava o vínculo no banco e o repete como 409 `Category already linked`', async () => {
      const rota = `${BASE}/specific-objectives/${cat.objetivos.b}/categories`;
      const antes = await vinculosObjetivo(cat.objetivos.b);
      expect(antes).toEqual([cat.categorias.tea]);
      const ok = await api.post(rota, { code: cat.categorias.epi }, admin);
      expect([ok.status, ok.data]).toEqual([201, { success: true, data: { code: cat.categorias.epi, title: 'Epilepsia' } }]);
      expect(await vinculosObjetivo(cat.objetivos.b)).toEqual([cat.categorias.tea, cat.categorias.epi].sort());
      const autor = (await pool.query(`SELECT created_by FROM therapeutic_objective_icd_categories WHERE objective_id = $1 AND category_code = $2`, [cat.objetivos.b, cat.categorias.epi])).rows[0].created_by;
      expect(autor).toBe(admin.uid);
      const repetido = await api.post(rota, { code: cat.categorias.epi }, admin);
      expect([repetido.status, repetido.data]).toEqual([409, { success: false, error: 'Category already linked', code: 'icd_category_already_linked' }]);
      await pool.query(`DELETE FROM therapeutic_objective_icd_categories WHERE objective_id = $1 AND category_code = $2`, [cat.objetivos.b, cat.categorias.epi]);
    });

    it('422 `Invalid ICD category` (`icd_category_invalid`) para código fora do release corrente e para código fora do formato; 404 `Catalog item not found` para objetivo inexistente; nada é gravado', async () => {
      const rota = `${BASE}/specific-objectives/${cat.objetivos.b}/categories`;
      for (const code of ['ZR97', 'zr21', 'ZR2']) {
        const r = await api.post(rota, { code }, admin);
        expect([r.status, r.data]).toEqual([422, { success: false, error: 'Invalid ICD category', code: 'icd_category_invalid' }]);
      }
      const orfao = await api.post(`${BASE}/specific-objectives/${UUID_INEXISTENTE}/categories`, { code: cat.categorias.epi }, admin);
      expect([orfao.status, orfao.data]).toEqual([404, { success: false, error: 'Catalog item not found', code: 'catalog_item_not_found' }]);
      expect(await vinculosObjetivo(cat.objetivos.b)).toEqual([cat.categorias.tea]);
    });

    it('400 para corpo sem `code`, com chave a mais (zod `.strict()`) e `code` vazio — só NOMES de campo voltam; 400 `Invalid params` para `:itemId` não-UUID', async () => {
      const rota = `${BASE}/specific-objectives/${cat.objetivos.b}/categories`;
      for (const corpo of [{}, { code: cat.categorias.epi, extra: 1 }, { code: '' }]) {
        const r = await api.post(rota, corpo, admin);
        expect(r.status).toBe(400);
        expect(r.data).toMatchObject({ success: false, error: 'Invalid body' });
      }
      expect((await api.post(rota, { code: '' }, admin)).data.details).toEqual({ fields: ['code'] });
      const ruim = await api.post(`${BASE}/specific-objectives/nao-e-uuid/categories`, { code: cat.categorias.epi }, admin);
      expect([ruim.status, ruim.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      expect(await vinculosObjetivo(cat.objetivos.b)).toEqual([cat.categorias.tea]);
    });

    it('recrutadora: 403 `Admin access required`; prestador: 403 `Staff access required`; sem token: 401 — e nada é gravado', async () => {
      const rota = `${BASE}/specific-objectives/${cat.objetivos.b}/categories`;
      const rec = await api.post(rota, { code: cat.categorias.epi }, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const prest = await api.post(rota, { code: cat.categorias.epi }, prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.post(rota, { code: cat.categorias.epi })).status).toBe(401);
      expect(await vinculosObjetivo(cat.objetivos.b)).toEqual([cat.categorias.tea]);
    });

    it('LISTA: objetivo INATIVO aceita vínculo novo (201) — a rota não confere `active`', async () => {
      const r = await api.post(`${BASE}/specific-objectives/${cat.objetivos.inativo}/categories`, { code: cat.categorias.epi }, admin);
      expect([r.status, r.data.data]).toEqual([201, { code: cat.categorias.epi, title: 'Epilepsia' }]);
      await pool.query(`DELETE FROM therapeutic_objective_icd_categories WHERE objective_id = $1 AND category_code = $2`, [cat.objetivos.inativo, cat.categorias.epi]);
    });
  });

  describe('284 DELETE activities/:itemId/categories/:code', () => {
    it('admin: 200 `{ data: { removed: true } }` apaga SÓ o vínculo da atividade (o do objetivo fica) e repetir responde `removed: false`', async () => {
      const rota = `${BASE}/activities/${cat.atividades.b}/categories/${cat.categorias.tea}`;
      expect(await vinculosAtividade(cat.atividades.b)).toEqual([cat.categorias.tea]);
      const ok = await api.delete(rota, admin);
      expect([ok.status, ok.data]).toEqual([200, { success: true, data: { removed: true } }]);
      expect(await vinculosAtividade(cat.atividades.b)).toEqual([]);
      expect(await vinculosObjetivo(cat.objetivos.b)).toEqual([cat.categorias.tea]);
      const de_novo = await api.delete(rota, admin);
      expect([de_novo.status, de_novo.data]).toEqual([200, { success: true, data: { removed: false } }]);
      await pool.query(`INSERT INTO therapeutic_activity_icd_categories (activity_id, objective_id, category_code, created_by) VALUES ($1, $2, $3, 'crr2')`, [cat.atividades.b, cat.objetivos.b, cat.categorias.tea]);
    });

    it('LISTA: atividade inexistente e categoria nunca ligada respondem 200 `removed: false` (nunca 404)', async () => {
      const semAtividade = await api.delete(`${BASE}/activities/${UUID_INEXISTENTE}/categories/${cat.categorias.tea}`, admin);
      expect([semAtividade.status, semAtividade.data]).toEqual([200, { success: true, data: { removed: false } }]);
      const semVinculo = await api.delete(`${BASE}/activities/${cat.atividades.b}/categories/${cat.categorias.epi}`, admin);
      expect([semVinculo.status, semVinculo.data]).toEqual([200, { success: true, data: { removed: false } }]);
      expect(await vinculosAtividade(cat.atividades.b)).toEqual([cat.categorias.tea]);
    });

    it('LISTA: `:code` fora da forma de categoria responde 422 `icd_category_invalid` (a rota só valida tamanho 1..20; a forma é do domínio), enquanto `:itemId` não-UUID é 400 `Invalid params`', async () => {
      const ruim = await api.delete(`${BASE}/activities/${cat.atividades.b}/categories/zr2`, admin);
      expect([ruim.status, ruim.data]).toEqual([422, { success: false, error: 'Invalid ICD category', code: 'icd_category_invalid' }]);
      const naoUuid = await api.delete(`${BASE}/activities/nao-e-uuid/categories/${cat.categorias.tea}`, admin);
      expect([naoUuid.status, naoUuid.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      expect(await vinculosAtividade(cat.atividades.b)).toEqual([cat.categorias.tea]);
    });

    it('recrutadora: 403 `Admin access required`; prestador: 403 `Staff access required`; sem token: 401 — e o vínculo continua', async () => {
      const rota = `${BASE}/activities/${cat.atividades.b}/categories/${cat.categorias.tea}`;
      const rec = await api.delete(rota, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const prest = await api.delete(rota, prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.delete(rota)).status).toBe(401);
      expect(await vinculosAtividade(cat.atividades.b)).toEqual([cat.categorias.tea]);
    });
  });
});
