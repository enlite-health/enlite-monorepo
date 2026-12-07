/**
 * Caracterização L1 (patient-service) — grupo DOCUMENTOS DO PACIENTE (1 rota; T280 nº 194; card #72, T283).
 *
 *   194 POST /api/admin/patients/:id/documents      (aba "Documentos": upload multipart `file` + `label`)
 *
 * HTTP real contra a API da stack de teste (multipart de verdade, `fetch` + `FormData`), Postgres real, nenhum mock de dado.
 * Efeito para fora: GCS (bucket `PATIENT_DOCUMENTS_BUCKET`) e Cloud KMS. Na stack de teste o bucket NÃO está configurado
 * (`docker-compose.test.yml` só define `GCS_PATIENT_PHOTOS_BUCKET`), o KMS é passthrough em NODE_ENV=test e a rede de terceiros é
 * bloqueada: o upload de um arquivo VÁLIDO falha no `storage` ANTES de qualquer gravação (500) e a prova é a contagem de
 * `patient_documents` do paciente = 0. O caminho feliz (201, objeto no bucket, linha cifrada) é coberto pelo harness em processo com
 * emulador de GCS: `patient-documents/*.e2e.test.ts` (`documentsE2eHelpers.ts`).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - A ordem das validações é: label → paciente existe → tipo/conteúdo do arquivo → bucket. Um `label` ausente responde 400 até
 *     para paciente que não existe (não vira 404), e um arquivo válido num ambiente sem bucket responde 500 `Internal error`
 *     genérico (sem código), embora o erro de configuração seja conhecido (`ConversationAttachmentBucketNotConfiguredError`).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { API_URL, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const TAG = `crl1-dc-${Date.now()}`;

/** Um PDF mínimo, sem conteúdo ativo (só o cabeçalho e uma página vazia): o validador o aceita pelo tipo. */
const PDF_VALIDO = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');
const PDF_ATIVO = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /OpenAction << /S /JavaScript >> >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');
const TEXTO = Buffer.from('texto sintetico qualquer, nao e documento', 'utf8');

describe('L1 · documentos do paciente — 1 rota (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  let patientId: string;

  async function subir(
    id: string,
    arquivo: { buffer: Buffer; nome: string; tipo: string } | null,
    campos: Record<string, string>,
    headers: Record<string, string> | null,
  ): Promise<{ status: number; body: any }> {
    const form = new FormData();
    for (const [k, v] of Object.entries(campos)) form.set(k, v);
    if (arquivo) form.set('file', new Blob([arquivo.buffer], { type: arquivo.tipo }), arquivo.nome);
    const res = await fetch(`${API_URL}/api/admin/patients/${id}/documents`, { method: 'POST', headers: headers ?? {}, body: form });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  const documentos = async (id: string): Promise<number> =>
    (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM patient_documents WHERE patient_id = $1`, [id])).rows[0].n;

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl1-dc-admin', 'admin');
    recruiter = await staffAuth('crl1-dc-recruiter', 'recruiter');
    patientId = randomUUID();
    await pool.query(
      `INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, status, is_test)
       VALUES ($1, $2, 'Crl1Documentos', 'Sintetico', 'AR', 'ACTIVE', true)`,
      [patientId, `${TAG}-base`],
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM patient_documents WHERE patient_id = $1`, [patientId]);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id LIKE $1`, [`${TAG}%`]);
    await pool.end();
  });

  describe('#194 POST /api/admin/patients/:id/documents', () => {
    const pdf = { buffer: PDF_VALIDO, nome: 'documento-sintetico.pdf', tipo: 'application/pdf' };

    it('400 `file é obrigatório (multipart)` quando só vem o campo `label`', async () => {
      const res = await subir(patientId, null, { label: 'Estudio sintetico' }, admin.headers);
      expect([res.status, res.body]).toEqual([400, { success: false, error: 'file é obrigatório (multipart)' }]);
      expect(await documentos(patientId)).toBe(0);
    });

    it('400 INVALID_DOCUMENT_LABEL (label ausente, só espaços ou > 255) — e ANTES de olhar o paciente: vale até para paciente inexistente', async () => {
      const mensagem = 'label é obrigatório (1 a 255 caracteres, sem contar espaços nas pontas)';
      const casos: Array<[string, Record<string, string>]> = [
        [patientId, {}],
        [patientId, { label: '   ' }],
        [patientId, { label: 'x'.repeat(256) }],
        [UUID_INEXISTENTE, {}],
      ];
      for (const [id, campos] of casos) {
        const res = await subir(id, pdf, campos, admin.headers);
        expect([res.status, res.body]).toEqual([400, { success: false, error: mensagem, code: 'INVALID_DOCUMENT_LABEL' }]);
      }
      expect(await documentos(patientId)).toBe(0);
    });

    it('404 PATIENT_NOT_FOUND para paciente inexistente (com label válido)', async () => {
      const res = await subir(UUID_INEXISTENTE, pdf, { label: 'Estudio sintetico' }, admin.headers);
      expect([res.status, res.body]).toEqual([404, { success: false, error: 'Patient not found', code: 'PATIENT_NOT_FOUND' }]);
    });

    it('415 para arquivo que não é PDF/PNG/JPEG/DOCX (texto) e para PDF com conteúdo ativo (`/OpenAction`, `/JavaScript`) — nada gravado', async () => {
      const texto = await subir(patientId, { buffer: TEXTO, nome: 'nota.txt', tipo: 'text/plain' }, { label: 'Estudio sintetico' }, admin.headers);
      expect([texto.status, texto.body]).toEqual([
        415,
        { success: false, error: 'Tipo de arquivo não reconhecido', code: 'UNSUPPORTED_MEDIA_TYPE' },
      ]);

      const ativo = await subir(patientId, { buffer: PDF_ATIVO, nome: 'ativo.pdf', tipo: 'application/pdf' }, { label: 'Estudio sintetico' }, admin.headers);
      expect([ativo.status, ativo.body]).toEqual([
        415,
        { success: false, error: 'PDF contém conteúdo ativo não permitido', code: 'MALICIOUS_CONTENT_DETECTED' },
      ]);
      expect(await documentos(patientId)).toBe(0);
    });

    it('PDF VÁLIDO na stack sem bucket de documentos = 500 `Internal error` (LISTA) e NADA gravado: o GCS nunca é alcançado', async () => {
      const res = await subir(patientId, pdf, { label: 'Estudio sintetico' }, admin.headers);
      expect([res.status, res.body]).toEqual([500, { success: false, error: 'Internal error' }]);
      expect(await documentos(patientId)).toBe(0);
    });

    it('401 sem token; 403 para recrutador (só admin) — nenhum dos dois grava', async () => {
      const semToken = await subir(patientId, pdf, { label: 'Estudio sintetico' }, null);
      expect(semToken.status).toBe(401);
      const recr = await subir(patientId, pdf, { label: 'Estudio sintetico' }, recruiter.headers);
      expect(recr.status).toBe(403);
      expect(recr.body).toMatchObject({ success: false });
      expect(await documentos(patientId)).toBe(0);
    });
  });
});
