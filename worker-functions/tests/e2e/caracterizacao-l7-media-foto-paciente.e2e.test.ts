/**
 * Caracterização L7 (media-service) — FOTO DO PACIENTE, ramos de recusa (1 rota; T280 nº 209; card #72, T283).
 *
 *   209 POST /api/admin/patients/:id/photo   (multipart `file`, image/jpeg|png, ≤ 5 MB)
 *
 * O caminho feliz (201 `{ success, data: { hasPhoto:true } }`, linha em `patient_photos`, objeto no bucket certo, GET assina, DELETE apaga linha e
 * objeto) JÁ está coberto com status + corpo + efeito no banco e no GCS em `patient-photo.e2e.test.ts` (describe "Patient photo — HTTP real, Postgres
 * real, GCS real (fake-gcs)", casos 1 e 2). Aqui entra o que ele NÃO congela: TODOS os ramos de recusa e a autenticação — para o media-service (#51)
 * passar no mesmo teste antes de a rota sair do monólito.
 *
 * HTTP real contra a API da stack de teste (token mock de staff com país AR), Postgres real, multipart de verdade. Massa sintética: paciente
 * `createPatientFixture` (sem texto clínico), arquivos de bytes sintéticos (nenhuma foto real).
 *
 * Efeito para fora [GCS] (T280: `UploadPatientPhotoUseCase.ts:39`, classe E): `GCS_EMULATOR_HOST=http://fake-gcs:4443` na stack; `storage.googleapis.com`
 * resolve para 127.0.0.1 (`extra_hosts`). TODOS os casos deste arquivo respondem ANTES de o use case tocar o bucket (validação do multer, do mimetype,
 * da existência do paciente e do processador de imagem rodam antes do `upload`): a prova de 0 chamada é a ausência de linha em `patient_photos` + o
 * status de recusa; o upload bem-sucedido contra o fake-gcs fica no arquivo acima.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - a ORDEM das recusas é: id inválido (400) → arquivo ausente (400) → mimetype (415) → paciente inexistente (404) → imagem inválida (422). Um
 *     `text/plain` para paciente que não existe responde 415, não 404.
 *   - o mimetype é o declarado pelo CLIENTE no multipart (`image/jpeg` com bytes de texto passa do 415 e cai no 422 do processador).
 *   - recrutadora (sem célula de admin) passa do guard desta rota: com bytes inválidos recebe o mesmo 422 do admin; a célula `patient_identity:update`
 *     NÃO tem `untilEnforced: admin` e o engine está desligado na stack de teste.
 *   - estouro do limite do multer responde 413 `{ code: "FILE_TOO_LARGE" }` com `error: "Arquivo excede o limite"` (outro formato que o 413 do processador,
 *     `PHOTO_TOO_LARGE`, inalcançável pela borda porque o multer corta antes) — e o corte vale JÁ para exatamente 5 MB, apesar do comentário do
 *     controller dizer "≤5MB".
 *   - o campo do arquivo precisa se chamar `file`; outro nome vira 400 `Falha no upload multipart`.
 */
import FormData from 'form-data';
import { Pool } from 'pg';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { createPatientFixture, waitForBackend } from './helpers';

const api = clienteApi();
const tokenWorker = {
  headers: { Authorization: 'Bearer mock_' + Buffer.from(JSON.stringify({ uid: 'crl7-ph-worker', email: 'crl7-ph-worker@e2e.local', role: 'worker' })).toString('base64') },
};
const LIMITE = 5 * 1024 * 1024;

describe('L7 · media · foto do paciente — rota 209, ramos de recusa (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  let paciente = '';

  const fotosDe = async (id: string): Promise<number> => (await pool.query(`SELECT 1 FROM patient_photos WHERE patient_id = $1`, [id])).rowCount ?? 0;
  const enviar = (id: string, conteudo: Buffer | null, opts: { mime?: string; campo?: string; auth?: StaffAuth | typeof tokenWorker | null } = {}) => {
    const url = `/api/admin/patients/${id}/photo`;
    const auth = opts.auth === undefined ? admin : opts.auth;
    if (conteudo === null) return api.post(url, undefined, { headers: { ...(auth ? auth.headers : {}) } });
    const form = new FormData();
    form.append(opts.campo ?? 'file', conteudo, { filename: 'foto.bin', contentType: opts.mime ?? 'image/jpeg' });
    return api.post(url, form, { headers: { ...form.getHeaders(), ...(auth ? auth.headers : {}) } });
  };

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crl7-ph-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crl7-ph-rec', 'recruiter', 'AR');
    paciente = await createPatientFixture(pool, 'crl7-photo');
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM patient_photos WHERE patient_id = $1`, [paciente]);
    await pool.query(`DELETE FROM patients WHERE id = $1`, [paciente]);
    await pool.end();
  });

  it('400 `Invalid params` quando o id do paciente não é UUID (antes de olhar o arquivo)', async () => {
    const res = await enviar('nao-e-uuid', Buffer.from('x'));
    expect(res.status).toBe(400);
    expect(res.data).toEqual({ success: false, error: 'Invalid params' });
  });

  it('400 `file é obrigatório (multipart)` sem corpo; 400 `Falha no upload multipart` com o arquivo no campo errado (o multer só aceita `file`); nenhuma linha criada', async () => {
    const semCorpo = await enviar(paciente, null);
    expect([semCorpo.status, semCorpo.data]).toEqual([400, { success: false, error: 'file é obrigatório (multipart)' }]);
    const campoErrado = await enviar(paciente, Buffer.from('x'), { campo: 'foto' });
    expect([campoErrado.status, campoErrado.data]).toEqual([400, { success: false, error: 'Falha no upload multipart' }]);
    expect(await fotosDe(paciente)).toBe(0);
  });

  it('415 `Content-Type não aceito` para text/plain, image/gif e application/pdf declarados; nenhuma linha criada', async () => {
    for (const mime of ['text/plain', 'image/gif', 'application/pdf']) {
      const res = await enviar(paciente, Buffer.from('x'), { mime });
      expect({ mime, status: res.status, data: res.data }).toEqual({ mime, status: 415, data: { success: false, error: 'Content-Type não aceito (image/jpeg ou image/png)' } });
    }
    expect(await fotosDe(paciente)).toBe(0);
  });

  it('LISTA: mimetype ruim para paciente que NÃO existe responde 415 (a checagem do tipo vem antes da existência)', async () => {
    const res = await enviar(UUID_INEXISTENTE, Buffer.from('x'), { mime: 'text/plain' });
    expect(res.status).toBe(415);
  });

  it('404 `Patient not found` para UUID bem formado que não existe (mimetype ok)', async () => {
    const res = await enviar(UUID_INEXISTENTE, Buffer.from('x'));
    expect(res.status).toBe(404);
    expect(res.data).toEqual({ success: false, error: 'Patient not found' });
  });

  it('422 `INVALID_PHOTO` para bytes que não são JPEG/PNG apesar do mimetype declarado (image/jpeg e image/png); nenhuma linha criada', async () => {
    for (const mime of ['image/jpeg', 'image/png']) {
      const res = await enviar(paciente, Buffer.from('isto nao e uma imagem'), { mime });
      expect(res.status).toBe(422);
      expect(res.data).toEqual({
        success: false,
        error: 'Imagem de foto do paciente inválida: arquivo não é uma imagem JPEG/PNG válida',
        code: 'INVALID_PHOTO',
      });
    }
    expect(await fotosDe(paciente)).toBe(0);
  });

  it('413 `FILE_TOO_LARGE` para arquivo acima de 5 MB (cortado pelo multer); LISTA: exatamente 5 MB TAMBÉM é cortado; 1 byte a menos passa do multer e cai no 422 do processador', async () => {
    const grande = await enviar(paciente, Buffer.alloc(LIMITE + 1024, 1));
    expect(grande.status).toBe(413);
    expect(grande.data).toEqual({ success: false, error: 'Arquivo excede o limite', code: 'FILE_TOO_LARGE' });
    const noLimite = await enviar(paciente, Buffer.alloc(LIMITE, 1));
    expect([noLimite.status, noLimite.data]).toEqual([413, { success: false, error: 'Arquivo excede o limite', code: 'FILE_TOO_LARGE' }]);
    const abaixo = await enviar(paciente, Buffer.alloc(LIMITE - 1, 1));
    expect(abaixo.status).toBe(422);
    expect(abaixo.data.code).toBe('INVALID_PHOTO');
    expect(await fotosDe(paciente)).toBe(0);
  });

  it('401 `Authorization header required` sem token; 403 `Staff access required` para prestador; nenhuma linha criada', async () => {
    const sem = await enviar(paciente, Buffer.from('x'), { auth: null });
    expect([sem.status, sem.data]).toEqual([401, { success: false, error: 'Authorization header required' }]);
    const wk = await enviar(paciente, Buffer.from('x'), { auth: tokenWorker });
    expect([wk.status, wk.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
    expect(await fotosDe(paciente)).toBe(0);
  });

  it('LISTA: recrutadora passa do guard (mesmo 422 do admin para bytes inválidos; 415 e 404 idem)', async () => {
    const lixo = await enviar(paciente, Buffer.from('isto nao e uma imagem'), { auth: recrutadora });
    expect([lixo.status, lixo.data.code]).toEqual([422, 'INVALID_PHOTO']);
    expect((await enviar(paciente, Buffer.from('x'), { auth: recrutadora, mime: 'text/plain' })).status).toBe(415);
    expect((await enviar(UUID_INEXISTENTE, Buffer.from('x'), { auth: recrutadora })).status).toBe(404);
    expect(await fotosDe(paciente)).toBe(0);
  });
});

