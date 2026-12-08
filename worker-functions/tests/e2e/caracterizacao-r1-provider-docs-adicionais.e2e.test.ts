/**
 * Caracterização R1 (provider) — DOCUMENTOS ADICIONAIS DO PRESTADOR, lado staff (4 rotas; T280 nº 365, 366, 367, 368; card #72, T283).
 *
 *   365 GET    /api/admin/workers/:id/additional-documents
 *   366 POST   /api/admin/workers/:id/additional-documents
 *   368 POST   /api/admin/workers/:id/additional-documents/upload-url
 *   367 DELETE /api/admin/workers/:id/additional-documents/:docId
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o provider-service passar no mesmo teste: status, corpo completo, efeito no banco.
 * HTTP real contra a API da stack de teste (token mock de staff com país AR/BR), Postgres real, nenhum mock de dado. Massa sintética:
 * worker `crr1-w-*` (`semearWorkerSintetico`), rótulos "crr1 ...", caminhos de objeto fictícios (nenhum documento real).
 *
 * Efeito para fora [GCS] (T280: `AdminAdditionalDocsController.ts:31` e `GCSStorageService.ts:94`/`deleteFile`, classe E): a stack roda o
 * `GCSStorageService` em MOCK MODE (`NODE_ENV=test` e sem `GCP_PROJECT_ID`): `upload-url` devolve `http://localhost:8080/mock-gcs-upload?...`
 * (nunca uma URL assinada de `storage.googleapis.com`) e `deleteFile` só loga. A prova de 0 chamada real está nas asserções: o `signedUrl`
 * tem de começar pelo marcador do mock — URL assinada de verdade teria o host do GCS. `storage.googleapis.com` também resolve para 127.0.0.1
 * em `extra_hosts` (docker-compose.test.yml) e o contêiner da API é bloqueado por `scripts/rede-bloqueada-no-conteiner.cjs`.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - `:id` que não é UUID derruba o GET em 500 `Internal server error` (a query do Postgres falha no cast), não 400/404.
 *   - `upload-url` NÃO confere se o prestador existe (200 para UUID inexistente) e cai em `application/pdf` para qualquer `contentType`
 *     fora de pdf/jpeg/png (inclusive sem corpo): nunca recusa o tipo.
 *   - `DELETE` de documento que não existe (ou de `docId` que não é UUID, ou de documento de OUTRO prestador) responde 500, não 404; o
 *     404 `Document not found` só sai da 2ª camada do GCS (`DocumentPathOwnershipError`), inalcançável pela borda com o mock de GCS.
 *   - `POST` para prestador que não existe responde 500 (violação de FK), não 404.
 *   - recrutadora passa nas 4 rotas (a família `worker_document` não tem `untilEnforced: admin` e o engine está desligado na stack).
 *   - o limite do rótulo (255) é medido ANTES do `trim`; o rótulo salvo é o aparado.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { clienteApi, novoPool, UUID_INEXISTENTE, UUID_RE } from './helpers/caracterizacaoL1';
import { headersPrestador, limparWorkersSinteticos, semearWorkerSintetico } from './helpers/caracterizacaoL5';
import { tokenMock } from './helpers/permissionFamilyHarness';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';

const api = clienteApi();
const PREFIXO = 'crr1-';
const MOCK_GCS = 'http://localhost:8080/mock-gcs-upload?path=';

describe('R1 · provider · documentos adicionais (lado staff) — rotas 365, 366, 367, 368 (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  let workerId = '';
  let outroId = '';
  const semGrant = { headers: { Authorization: tokenMock('crr1-sem-grant', 'recruiter') } };
  const base = (id = workerId): string => `/api/admin/workers/${id}/additional-documents`;
  const linhas = async (id: string): Promise<Array<{ id: string; label: string; file_path: string }>> =>
    (await pool.query(`SELECT id, label, file_path FROM worker_additional_documents WHERE worker_id = $1 ORDER BY created_at, id`, [id])).rows;
  const semear = async (id: string, label: string, filePath: string): Promise<string> =>
    (await pool.query(`INSERT INTO worker_additional_documents (worker_id, label, file_path) VALUES ($1, $2, $3) RETURNING id`, [id, label, filePath])).rows[0].id;
  const caminho = (id: string, ext = 'pdf'): string => `workers/${id}/additional/${randomUUID()}.${ext}`;

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crr1-docs-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crr1-docs-rec', 'recruiter', 'AR');
    workerId = (await semearWorkerSintetico(pool, PREFIXO)).id;
    outroId = (await semearWorkerSintetico(pool, PREFIXO)).id;
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM worker_additional_documents WHERE worker_id = ANY($1::uuid[])`, [[workerId, outroId]]);
    await limparWorkersSinteticos(pool, [workerId, outroId]);
    await pool.end();
  });

  describe('guarda comum às 4 rotas', () => {
    it('401 `Authorization header required` sem token; 403 `Staff access required` para prestador; 403 COUNTRY_SCOPE_REQUIRED para staff sem país concedido', async () => {
      const chamadas: Array<[string, string]> = [['get', base()], ['post', base()], ['post', `${base()}/upload-url`], ['delete', `${base()}/${UUID_INEXISTENTE}`]];
      for (const [metodo, url] of chamadas) {
        const sem = await api.request({ method: metodo, url, data: metodo === 'post' ? {} : undefined });
        expect({ url, status: sem.status, data: sem.data }).toEqual({ url, status: 401, data: { success: false, error: 'Authorization header required' } });
        const prest = await api.request({ method: metodo, url, data: metodo === 'post' ? {} : undefined, ...headersPrestador('crr1-docs-worker') });
        expect({ url, status: prest.status, data: prest.data }).toEqual({ url, status: 403, data: { success: false, error: 'Staff access required' } });
        const sg = await api.request({ method: metodo, url, data: metodo === 'post' ? {} : undefined, ...semGrant });
        expect({ url, status: sg.status, error: sg.data.error }).toEqual({ url, status: 403, error: 'COUNTRY_SCOPE_REQUIRED' });
      }
    });
  });

  describe('365 GET lista', () => {
    it('200 `{ success, data: [] }` sem documentos; depois de semear 2, devolve os 2 (mais novo primeiro) com `id, workerId, label, filePath, uploadedAt, createdAt`; só os do :id', async () => {
      const vazio = await api.get(base(), admin);
      expect([vazio.status, vazio.data]).toEqual([200, { success: true, data: [] }]);
      const a = await semear(workerId, 'crr1 primeiro', caminho(workerId));
      const b = await semear(workerId, 'crr1 segundo', caminho(workerId, 'png'));
      await semear(outroId, 'crr1 do outro', caminho(outroId));
      const res = await api.get(base(), admin);
      expect(res.status).toBe(200);
      expect(res.data.data.map((d: { id: string }) => d.id)).toEqual([b, a]);
      expect(Object.keys(res.data.data[0]).sort()).toEqual(['createdAt', 'filePath', 'id', 'label', 'uploadedAt', 'workerId']);
      expect(res.data.data[0]).toMatchObject({ workerId, label: 'crr1 segundo' });
      expect(res.data.data[0].filePath).toMatch(new RegExp(`^workers/${workerId}/additional/${UUID_RE.source.slice(1, -1)}\\.png$`, 'i'));
    });

    it('recrutadora também lê (200); LISTA: prestador inexistente responde 200 `data: []`; `:id` não-UUID responde 500', async () => {
      expect((await api.get(base(), recrutadora)).status).toBe(200);
      const inexistente = await api.get(base(UUID_INEXISTENTE), admin);
      expect([inexistente.status, inexistente.data]).toEqual([200, { success: true, data: [] }]);
      const ruim = await api.get(base('nao-e-uuid'), admin);
      expect([ruim.status, ruim.data]).toEqual([500, { success: false, error: 'Internal server error' }]);
    });
  });

  describe('368 POST upload-url', () => {
    it('200 com o marcador do GCS MOCK (0 chamada real) e `filePath` `workers/:id/additional/<uuid>.<ext>` para pdf, jpeg e png; nenhuma linha criada', async () => {
      const antes = (await linhas(workerId)).length;
      for (const [contentType, ext] of [['application/pdf', 'pdf'], ['image/jpeg', 'jpg'], ['image/png', 'png']]) {
        const res = await api.post(`${base()}/upload-url`, { contentType }, admin);
        expect(res.status).toBe(200);
        expect(Object.keys(res.data.data).sort()).toEqual(['filePath', 'signedUrl']);
        expect(res.data.data.filePath).toMatch(new RegExp(`^workers/${workerId}/additional/${UUID_RE.source.slice(1, -1)}\\.${ext}$`, 'i'));
        expect(res.data.data.signedUrl).toBe(`${MOCK_GCS}${encodeURIComponent(res.data.data.filePath)}`);
        expect(res.data.data.signedUrl).not.toContain('googleapis.com');
      }
      expect((await linhas(workerId)).length).toBe(antes);
    });

    it('LISTA: contentType fora de pdf/jpeg/png (ou ausente, ou sem corpo) vira `.pdf`; prestador inexistente também recebe 200; recrutadora passa', async () => {
      for (const corpo of [{ contentType: 'text/plain' }, {}, undefined]) {
        const res = await api.post(`${base()}/upload-url`, corpo, admin);
        expect(res.status).toBe(200);
        expect(res.data.data.filePath).toMatch(/\.pdf$/);
      }
      const inexistente = await api.post(`${base(UUID_INEXISTENTE)}/upload-url`, {}, admin);
      expect([inexistente.status, inexistente.data.data.filePath.startsWith(`workers/${UUID_INEXISTENTE}/additional/`)]).toEqual([200, true]);
      expect((await api.post(`${base()}/upload-url`, {}, recrutadora)).status).toBe(200);
    });
  });

  describe('366 POST salvar', () => {
    it('400 por rótulo ausente/em branco/acima de 255 (o rótulo vem ANTES do filePath), 400 sem filePath, 400 `filePath must belong to the target worker` fora do prefixo; nenhuma linha criada', async () => {
      const antes = (await linhas(workerId)).length;
      const rotuloRuim = { success: false, error: 'label is required (max 255 chars)' };
      for (const corpo of [{}, { label: '   ', filePath: caminho(workerId) }, { label: 'x'.repeat(256), filePath: caminho(workerId) }]) {
        const res = await api.post(base(), corpo, admin);
        expect([res.status, res.data]).toEqual([400, rotuloRuim]);
      }
      const semCaminho = await api.post(base(), { label: 'crr1 ok' }, admin);
      expect([semCaminho.status, semCaminho.data]).toEqual([400, { success: false, error: 'filePath is required' }]);
      for (const filePath of [caminho(outroId), 'workers/outro/additional/a.pdf', `workers/${workerId}/../${outroId}/additional/a.pdf`, 'qualquer-coisa.pdf']) {
        const res = await api.post(base(), { label: 'crr1 ok', filePath }, admin);
        expect({ filePath, status: res.status, data: res.data }).toEqual({ filePath, status: 400, data: { success: false, error: 'filePath must belong to the target worker' } });
      }
      expect((await linhas(workerId)).length).toBe(antes);
    });

    it('201 com o rótulo APARADO e a linha gravada no banco; rótulo de 255 passa; recrutadora também grava', async () => {
      const filePath = caminho(workerId);
      const res = await api.post(base(), { label: '  crr1 aparado  ', filePath }, admin);
      expect(res.status).toBe(201);
      expect(res.data.success).toBe(true);
      expect(res.data.data).toMatchObject({ workerId, label: 'crr1 aparado', filePath });
      expect(res.data.data.id).toMatch(UUID_RE);
      expect((await linhas(workerId)).find((l) => l.id === res.data.data.id)).toMatchObject({ label: 'crr1 aparado', file_path: filePath });
      expect((await api.post(base(), { label: 'y'.repeat(255), filePath: caminho(workerId) }, admin)).status).toBe(201);
      expect((await api.post(base(), { label: 'crr1 rec', filePath: caminho(workerId) }, recrutadora)).status).toBe(201);
    });

    it('LISTA: rótulo de 255 + espaços (256 antes do trim) é recusado; prestador inexistente com caminho do próprio prefixo responde 500 (FK)', async () => {
      const longo = await api.post(base(), { label: ` ${'z'.repeat(255)}`, filePath: caminho(workerId) }, admin);
      expect([longo.status, longo.data]).toEqual([400, { success: false, error: 'label is required (max 255 chars)' }]);
      const orfao = await api.post(base(UUID_INEXISTENTE), { label: 'crr1 orfao', filePath: caminho(UUID_INEXISTENTE) }, admin);
      expect([orfao.status, orfao.data]).toEqual([500, { success: false, error: 'Internal server error' }]);
    });
  });

  describe('367 DELETE', () => {
    it('200 `{ success: true }` e a linha some (caminho do prefixo: GCS mock só loga); caminho LEGADO fora do prefixo: 200 também, linha some (record_only)', async () => {
      const proprio = await semear(workerId, 'crr1 apagar', caminho(workerId));
      const legado = await semear(workerId, 'crr1 legado', 'legado/sem-prefixo.pdf');
      for (const id of [proprio, legado]) {
        const res = await api.delete(`${base()}/${id}`, admin);
        expect([res.status, res.data]).toEqual([200, { success: true }]);
        expect((await linhas(workerId)).some((l) => l.id === id)).toBe(false);
      }
    });

    it('LISTA: docId inexistente, não-UUID ou de OUTRO prestador responde 500 (não 404) e a linha do outro fica intacta; recrutadora apaga (200)', async () => {
      const doOutro = await semear(outroId, 'crr1 do outro 2', caminho(outroId));
      for (const docId of [UUID_INEXISTENTE, 'nao-e-uuid', doOutro]) {
        const res = await api.delete(`${base()}/${docId}`, admin);
        expect({ docId, status: res.status, data: res.data }).toEqual({ docId, status: 500, data: { success: false, error: 'Internal server error' } });
      }
      expect((await linhas(outroId)).some((l) => l.id === doOutro)).toBe(true);
      const meu = await semear(workerId, 'crr1 rec apaga', caminho(workerId));
      expect((await api.delete(`${base()}/${meu}`, recrutadora)).status).toBe(200);
    });
  });
});
