/**
 * Caracterização L1 (patient-service) — grupo PACIENTE ADMIN (8 rotas; T280 nº 114, 115, 134, 200, 211, 221, 222, 236; card #72, T283).
 *
 *   114 DELETE /api/admin/patient-chat-roles/:code        115 PATCH  /api/admin/patient-chat-roles/:code
 *   134 POST   /api/admin/patients/:id/activate           200 POST   /api/admin/patients/:id/external-contacts
 *   211 PATCH  /api/admin/patients/:id/professionals/:pid 221 PATCH  /api/admin/patients/:id/support-network
 *   222 PATCH  /api/admin/patients/:id/test-flag          236 POST   /api/admin/patients/map
 *
 * HTTP real contra a API da stack de teste (token mock de staff), Postgres real, nenhum mock de dado. Efeito para fora: NENHUM
 * destas 8 rotas chama canal externo (o KMS é passthrough em NODE_ENV=test — `phone_encrypted` é base64, nunca o número em claro).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 134 e 221 são tombstones: respondem 410 com `code` e não fazem nada (a ativação virou por serviço; a rede de apoio virou por
 *     linha). Intencional hoje, mas o patient-service precisa decidir se mantém o 410 ou remove a rota.
 *   - 222 aceita `isTest` em paciente real sem nenhuma confirmação: é só `admin`.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE, UUID_RE } from './helpers/caracterizacaoL1';

const TAG = `crl1-pa-${Date.now()}`;
const CHAT_A = '120363099100000001@g.us';

describe('L1 · paciente admin — 8 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  let patientId: string;
  const rolesCriados: string[] = [];

  async function semearPaciente(sufixo: string, nome = 'Crl1Paciente'): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, status, is_test)
       VALUES ($1, $2, $3, 'Sintetico', 'AR', 'ACTIVE', true)`,
      [id, `${TAG}-${sufixo}`, nome],
    );
    return id;
  }

  async function semearPapel(code: string): Promise<void> {
    await pool.query(
      `INSERT INTO patient_chat_roles (code, label_es, label_pt_br, is_exclusive, display_order, is_active, match_keywords)
       VALUES ($1, 'Rol sintetico', 'Papel sintetico', true, 9000, true, ARRAY['crl1']::text[])`,
      [code],
    );
    rolesCriados.push(code);
  }

  const lerPapel = async (code: string) =>
    (await pool.query(
      `SELECT code, label_es, label_pt_br, is_exclusive, display_order, is_active, match_keywords FROM patient_chat_roles WHERE code = $1`,
      [code],
    )).rows[0] ?? null;

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl1-pa-admin', 'admin');
    recruiter = await staffAuth('crl1-pa-recruiter', 'recruiter');
    patientId = await semearPaciente('base');
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM patient_chat_ids WHERE role = ANY($1::text[])`, [rolesCriados]);
    await pool.query(`DELETE FROM patient_chat_roles WHERE code = ANY($1::text[])`, [rolesCriados]);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id LIKE $1`, [`${TAG}%`]);
    await pool.end();
  });

  // ── 115 PATCH /api/admin/patient-chat-roles/:code ──────────────────────────────────────────────────────────────────

  describe('#115 PATCH /api/admin/patient-chat-roles/:code', () => {
    it('200 `{ success, data: papel }` com os 7 campos do papel; parcial (PATCH): o que não veio fica; grava no banco', async () => {
      await semearPapel('CRL1_PATCH');
      const res = await api.patch('/api/admin/patient-chat-roles/CRL1_PATCH', { labelEs: 'Rol editado', displayOrder: 9001 }, { headers: admin.headers });

      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(res.data.data).toEqual({
        code: 'CRL1_PATCH',
        labelEs: 'Rol editado',
        labelPtBr: 'Papel sintetico',
        isExclusive: true,
        displayOrder: 9001,
        isActive: true,
        matchKeywords: ['crl1'],
      });
      expect(await lerPapel('CRL1_PATCH')).toMatchObject({ label_es: 'Rol editado', label_pt_br: 'Papel sintetico', display_order: 9001, is_active: true });
    });

    it('desativar (`isActive:false`) grava is_active=false e devolve o papel desativado', async () => {
      await semearPapel('CRL1_OFF');
      const res = await api.patch('/api/admin/patient-chat-roles/CRL1_OFF', { isActive: false }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.data.isActive).toBe(false);
      expect((await lerPapel('CRL1_OFF')).is_active).toBe(false);
    });

    it('400 sem escrita: corpo vazio, campo desconhecido (`.strict()`), `code` no corpo e código de URL fora da forma', async () => {
      await semearPapel('CRL1_BAD');
      for (const body of [{}, { cor: 'vermelho' }, { code: 'OUTRO' }]) {
        const res = await api.patch('/api/admin/patient-chat-roles/CRL1_BAD', body, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
      }
      const url = await api.patch('/api/admin/patient-chat-roles/bad-code', { labelEs: 'x' }, { headers: admin.headers });
      expect(url.status).toBe(400);
      expect(url.data).toMatchObject({ success: false, error: 'Invalid params' });
      expect(await lerPapel('CRL1_BAD')).toMatchObject({ label_es: 'Rol sintetico', display_order: 9000 });
    });

    it('404 `CHAT_ROLE_NOT_FOUND` com o código em `details`', async () => {
      const res = await api.patch('/api/admin/patient-chat-roles/CRL1_NAO_EXISTE', { labelEs: 'x' }, { headers: admin.headers });
      expect(res.status).toBe(404);
      expect(res.data).toEqual({ success: false, error: 'Chat role not found', code: 'CHAT_ROLE_NOT_FOUND', details: { code: 'CRL1_NAO_EXISTE' } });
    });

    it('403 para staff que não é admin (célula `patient:update` sob `untilEnforced: admin`) e o banco não muda', async () => {
      await semearPapel('CRL1_403');
      const res = await api.patch('/api/admin/patient-chat-roles/CRL1_403', { labelEs: 'hackeado' }, { headers: recruiter.headers });
      expect(res.status).toBe(403);
      expect(res.data).toMatchObject({ success: false, error: 'Admin access required' });
      expect((await lerPapel('CRL1_403')).label_es).toBe('Rol sintetico');
    });

    it('401 sem token', async () => {
      const res = await api.patch('/api/admin/patient-chat-roles/CRL1_PATCH', { labelEs: 'x' });
      expect(res.status).toBe(401);
    });
  });

  // ── 114 DELETE /api/admin/patient-chat-roles/:code ─────────────────────────────────────────────────────────────────

  describe('#114 DELETE /api/admin/patient-chat-roles/:code', () => {
    it('204 sem corpo e a linha some do banco (DELETE de verdade, não desativação)', async () => {
      await semearPapel('CRL1_DEL');
      const res = await api.delete('/api/admin/patient-chat-roles/CRL1_DEL', { headers: admin.headers });
      expect(res.status).toBe(204);
      expect(res.data).toBe('');
      expect(await lerPapel('CRL1_DEL')).toBeNull();
    });

    it('409 `CHAT_ROLE_IN_USE` com a contagem quando algum paciente usa o papel; nada é apagado', async () => {
      await semearPapel('CRL1_USO');
      await pool.query(`INSERT INTO patient_chat_ids (patient_id, role, chat_id, is_exclusive) VALUES ($1, 'CRL1_USO', $2, true)`, [patientId, CHAT_A]);

      const res = await api.delete('/api/admin/patient-chat-roles/CRL1_USO', { headers: admin.headers });

      expect(res.status).toBe(409);
      expect(res.data).toEqual({
        success: false,
        error: 'Chat role is in use by 1 patient(s)',
        code: 'CHAT_ROLE_IN_USE',
        details: { code: 'CRL1_USO', patientCount: 1, operation: 'delete' },
      });
      expect(await lerPapel('CRL1_USO')).not.toBeNull();
    });

    it('404 `CHAT_ROLE_NOT_FOUND`; 400 para código fora da forma; 403 para recruiter; 401 sem token', async () => {
      const nao = await api.delete('/api/admin/patient-chat-roles/CRL1_NAO_EXISTE', { headers: admin.headers });
      expect(nao.status).toBe(404);
      expect(nao.data).toMatchObject({ success: false, code: 'CHAT_ROLE_NOT_FOUND', details: { code: 'CRL1_NAO_EXISTE' } });

      const forma = await api.delete('/api/admin/patient-chat-roles/bad-code', { headers: admin.headers });
      expect(forma.status).toBe(400);
      expect(forma.data).toMatchObject({ success: false, error: 'Invalid params' });

      await semearPapel('CRL1_DEL403');
      const rec = await api.delete('/api/admin/patient-chat-roles/CRL1_DEL403', { headers: recruiter.headers });
      expect(rec.status).toBe(403);
      expect(await lerPapel('CRL1_DEL403')).not.toBeNull();

      expect((await api.delete('/api/admin/patient-chat-roles/CRL1_DEL403')).status).toBe(401);
    });
  });

  // ── 134 POST /api/admin/patients/:id/activate (tombstone) ──────────────────────────────────────────────────────────

  describe('#134 POST /api/admin/patients/:id/activate', () => {
    it('410 `ACTIVATION_SPLIT` (tombstone) e o status do paciente NÃO muda', async () => {
      const antes = (await pool.query(`SELECT status FROM patients WHERE id = $1`, [patientId])).rows[0].status;
      const res = await api.post(`/api/admin/patients/${patientId}/activate`, {}, { headers: admin.headers });

      expect(res.status).toBe(410);
      expect(res.data).toEqual({
        success: false,
        error: 'ACTIVATION_SPLIT',
        code: 'ACTIVATION_SPLIT',
        detail: 'Use activate-recruitment en el servicio contratado; activar al paciente es un cambio de estado posterior.',
      });
      expect((await pool.query(`SELECT status FROM patients WHERE id = $1`, [patientId])).rows[0].status).toBe(antes);
    });

    it('401 sem token (a rota só exige staff — sem célula)', async () => {
      expect((await api.post(`/api/admin/patients/${patientId}/activate`, {})).status).toBe(401);
    });
  });

  // ── 221 PATCH /api/admin/patients/:id/support-network (tombstone) ─────────────────────────────────────────────────

  describe('#221 PATCH /api/admin/patients/:id/support-network', () => {
    it('410 `SUPPORT_NETWORK_LIST_WRITE_REMOVED` (tombstone), qualquer corpo, e nada é gravado', async () => {
      const res = await api.patch(`/api/admin/patients/${patientId}/support-network`, { responsibles: [{ name: 'Nao grava' }] }, { headers: admin.headers });

      expect(res.status).toBe(410);
      expect(res.data).toEqual({ success: false, error: 'SUPPORT_NETWORK_LIST_WRITE_REMOVED', code: 'SUPPORT_NETWORK_LIST_WRITE_REMOVED' });
      const linhas = (await pool.query(`SELECT count(*)::int AS n FROM patient_responsibles WHERE patient_id = $1`, [patientId])).rows[0].n;
      expect(linhas).toBe(0);
    });

    it('401 sem token', async () => {
      expect((await api.patch(`/api/admin/patients/${patientId}/support-network`, {})).status).toBe(401);
    });
  });

  // ── 222 PATCH /api/admin/patients/:id/test-flag ───────────────────────────────────────────────────────────────────

  describe('#222 PATCH /api/admin/patients/:id/test-flag', () => {
    it('200 `{ success, data: { isTest } }` e grava `patients.is_test` nos dois sentidos', async () => {
      const id = await semearPaciente('flag');
      const off = await api.patch(`/api/admin/patients/${id}/test-flag`, { isTest: false }, { headers: admin.headers });
      expect(off.status).toBe(200);
      expect(off.data).toEqual({ success: true, data: { isTest: false } });
      expect((await pool.query(`SELECT is_test FROM patients WHERE id = $1`, [id])).rows[0].is_test).toBe(false);

      const on = await api.patch(`/api/admin/patients/${id}/test-flag`, { isTest: true }, { headers: admin.headers });
      expect(on.status).toBe(200);
      expect(on.data).toEqual({ success: true, data: { isTest: true } });
      expect((await pool.query(`SELECT is_test FROM patients WHERE id = $1`, [id])).rows[0].is_test).toBe(true);
    });

    it('400 `Invalid body` para `isTest` que não é boolean, e a flag não muda', async () => {
      const corpo = await api.patch(`/api/admin/patients/${patientId}/test-flag`, { isTest: 'sim' }, { headers: admin.headers });
      expect(corpo.status).toBe(400);
      expect(corpo.data).toMatchObject({ success: false, error: 'Invalid body' });
      expect((await pool.query(`SELECT is_test FROM patients WHERE id = $1`, [patientId])).rows[0].is_test).toBe(true);
    });

    it('404 para paciente inexistente; 403 para recruiter (admin-only); 401 sem token', async () => {
      const nao = await api.patch(`/api/admin/patients/${UUID_INEXISTENTE}/test-flag`, { isTest: true }, { headers: admin.headers });
      expect(nao.status).toBe(404);
      expect(nao.data.success).toBe(false);

      const rec = await api.patch(`/api/admin/patients/${patientId}/test-flag`, { isTest: false }, { headers: recruiter.headers });
      expect(rec.status).toBe(403);
      expect((await pool.query(`SELECT is_test FROM patients WHERE id = $1`, [patientId])).rows[0].is_test).toBe(true);

      expect((await api.patch(`/api/admin/patients/${patientId}/test-flag`, { isTest: false })).status).toBe(401);
    });
  });

  // ── 200 POST /api/admin/patients/:id/external-contacts ────────────────────────────────────────────────────────────

  describe('#200 POST /api/admin/patients/:id/external-contacts', () => {
    it('201 `{ success, data: { id } }`; linha ativa no banco, telefone CIFRADO (nunca em claro), autor = uid do token', async () => {
      const id = await semearPaciente('ext');
      const telefone = '11-5555-0199';
      const res = await api.post(
        `/api/admin/patients/${id}/external-contacts`,
        { relation: 'TEACHER', name: 'Prof. Sintetica', phone: telefone },
        { headers: admin.headers },
      );

      expect(res.status).toBe(201);
      expect(res.data.success).toBe(true);
      expect(res.data.data.id).toMatch(UUID_RE);

      const linha = (await pool.query(
        `SELECT relation, name, active, phone_encrypted, created_by FROM patient_external_contacts WHERE id = $1 AND patient_id = $2`,
        [res.data.data.id, id],
      )).rows[0];
      expect(linha).toMatchObject({ relation: 'TEACHER', name: 'Prof. Sintetica', active: true, created_by: admin.uid });
      expect(linha.phone_encrypted).not.toBeNull();
      expect(linha.phone_encrypted).not.toBe(telefone);
      expect(linha.phone_encrypted).not.toContain('5555');
    });

    it('sem telefone também é 201 (phone opcional): coluna cifrada fica NULL', async () => {
      const id = await semearPaciente('ext2');
      const res = await api.post(`/api/admin/patients/${id}/external-contacts`, { relation: 'NEIGHBOR', name: 'Vecina Sintetica' }, { headers: admin.headers });
      expect(res.status).toBe(201);
      const linha = (await pool.query(`SELECT phone_encrypted FROM patient_external_contacts WHERE id = $1`, [res.data.data.id])).rows[0];
      expect(linha.phone_encrypted).toBeNull();
    });

    it('400 `Invalid body` com `details.fields` (relação fora do enum, chave extra, nome vazio) e NADA gravado', async () => {
      const id = await semearPaciente('ext3');
      const casos: Array<[Record<string, unknown>, string[]]> = [
        [{ relation: 'ALIEN', name: 'x' }, ['relation']],
        [{ relation: 'TEACHER', name: '   ' }, ['name']],
      ];
      for (const [body, campos] of casos) {
        const res = await api.post(`/api/admin/patients/${id}/external-contacts`, body, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid body', details: { fields: campos } });
      }
      const extra = await api.post(`/api/admin/patients/${id}/external-contacts`, { relation: 'TEACHER', name: 'x', extra: 1 }, { headers: admin.headers });
      expect(extra.status).toBe(400);
      const n = (await pool.query(`SELECT count(*)::int AS n FROM patient_external_contacts WHERE patient_id = $1`, [id])).rows[0].n;
      expect(n).toBe(0);
    });

    it('404 para paciente inexistente; 401 sem token', async () => {
      const nao = await api.post(`/api/admin/patients/${UUID_INEXISTENTE}/external-contacts`, { relation: 'TEACHER', name: 'x' }, { headers: admin.headers });
      expect(nao.status).toBe(404);
      expect(nao.data.success).toBe(false);
      expect((await api.post(`/api/admin/patients/${patientId}/external-contacts`, { relation: 'TEACHER', name: 'x' })).status).toBe(401);
    });
  });

  // ── 211 PATCH /api/admin/patients/:id/professionals/:pid ──────────────────────────────────────────────────────────

  describe('#211 PATCH /api/admin/patients/:id/professionals/:pid', () => {
    async function criarProfissional(id: string): Promise<string> {
      const res = await api.post(`/api/admin/patients/${id}/professionals`, { name: 'Dra. Sintetica', specialty: 'PHYSICIAN', phone: '11-5555-0211' }, { headers: admin.headers });
      expect(res.status).toBe(201);
      return res.data.data.id as string;
    }

    it('200 `{ success, data: { id } }` (só o id — não devolve a linha) e grava só o que veio no corpo', async () => {
      const id = await semearPaciente('prof');
      const pid = await criarProfissional(id);

      const res = await api.patch(`/api/admin/patients/${id}/professionals/${pid}`, { name: 'Dra. Editada', specialty: 'PSYCHIATRIST' }, { headers: admin.headers });

      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { id: pid } });
      const linha = (await pool.query(`SELECT name, specialty, phone_encrypted, active FROM patient_professionals WHERE id = $1`, [pid])).rows[0];
      expect(linha).toMatchObject({ name: 'Dra. Editada', specialty: 'PSYCHIATRIST', active: true });
      expect(linha.phone_encrypted).not.toBeNull(); // telefone não veio no PATCH: continua
    });

    it('`specialty: null` limpa a especialidade (null é valor, não ausência)', async () => {
      const id = await semearPaciente('prof2');
      const pid = await criarProfissional(id);
      const res = await api.patch(`/api/admin/patients/${id}/professionals/${pid}`, { specialty: null }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect((await pool.query(`SELECT specialty FROM patient_professionals WHERE id = $1`, [pid])).rows[0].specialty).toBeNull();
    });

    it('400 `Invalid body` com `details.fields` (specialty fora do enum, `name: null`) e a linha não muda', async () => {
      const id = await semearPaciente('prof3');
      const pid = await criarProfissional(id);
      const esp = await api.patch(`/api/admin/patients/${id}/professionals/${pid}`, { specialty: 'ALIENIGENA' }, { headers: admin.headers });
      expect(esp.status).toBe(400);
      expect(esp.data).toMatchObject({ success: false, error: 'Invalid body', details: { fields: ['specialty'] } });
      const nulo = await api.patch(`/api/admin/patients/${id}/professionals/${pid}`, { name: null }, { headers: admin.headers });
      expect(nulo.status).toBe(400);
      expect((await pool.query(`SELECT name FROM patient_professionals WHERE id = $1`, [pid])).rows[0].name).toBe('Dra. Sintetica');
    });

    it('404 `Professional not found` (pid inexistente) e 404 para profissional de OUTRO paciente; 401 sem token', async () => {
      const id = await semearPaciente('prof4');
      const outro = await semearPaciente('prof5');
      const pidOutro = await criarProfissional(outro);

      const nao = await api.patch(`/api/admin/patients/${id}/professionals/${UUID_INEXISTENTE}`, { name: 'x' }, { headers: admin.headers });
      expect(nao.status).toBe(404);
      expect(nao.data).toEqual({ success: false, error: 'Professional not found' });

      const cruzado = await api.patch(`/api/admin/patients/${id}/professionals/${pidOutro}`, { name: 'invade' }, { headers: admin.headers });
      expect(cruzado.status).toBe(404);
      expect((await pool.query(`SELECT name FROM patient_professionals WHERE id = $1`, [pidOutro])).rows[0].name).toBe('Dra. Sintetica');

      expect((await api.patch(`/api/admin/patients/${id}/professionals/${pidOutro}`, { name: 'x' })).status).toBe(401);
    });
  });

  // ── 236 POST /api/admin/patients/map ──────────────────────────────────────────────────────────────────────────────

  describe('#236 POST /api/admin/patients/map', () => {
    const PROVINCIA = `Crl1 Provincia ${TAG}`;
    let mapId: string;

    beforeAll(async () => {
      mapId = await semearPaciente('map', 'Crl1Mapa');
      await pool.query(
        `INSERT INTO patient_addresses (patient_id, country, lat, lng, state, city, neighborhood) VALUES ($1, 'AR', -34.6, -58.4, $2, 'Crl1 Ciudad', 'Crl1 Barrio')`,
        [mapId, PROVINCIA],
      );
    });

    it('200 `{ success, data: [pino], total, withoutCoordinates, truncated }` — um pino por endereço ativo, sem coluna clínica', async () => {
      const res = await api.post('/api/admin/patients/map', { country: 'AR', state: PROVINCIA }, { headers: admin.headers });

      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['data', 'success', 'total', 'truncated', 'withoutCoordinates']);
      expect(res.data).toMatchObject({ success: true, total: 1, withoutCoordinates: 0, truncated: false });
      expect(res.data.data).toHaveLength(1);
      const pino = res.data.data[0];
      expect(Object.keys(pino).sort()).toEqual(['addressId', 'city', 'distanceKm', 'id', 'lat', 'lng', 'name', 'neighborhood', 'openVacancies', 'state', 'status']);
      expect(pino).toMatchObject({
        id: mapId, name: 'Crl1Mapa Sintetico', lat: -34.6, lng: -58.4, status: 'ACTIVE',
        city: 'Crl1 Ciudad', neighborhood: 'Crl1 Barrio', state: PROVINCIA, openVacancies: 0, distanceKm: null,
      });
      expect(pino.addressId).toMatch(UUID_RE);
    });

    it('busca por NOME (`search`) é escopo válido e acha o paciente; curinga puro (`%%`) é 400', async () => {
      const achou = await api.post('/api/admin/patients/map', { country: 'AR', search: 'Crl1Mapa' }, { headers: admin.headers });
      expect(achou.status).toBe(200);
      expect(achou.data.data.map((p: { id: string }) => p.id)).toContain(mapId);

      const curinga = await api.post('/api/admin/patients/map', { country: 'AR', search: '%%%' }, { headers: admin.headers });
      expect(curinga.status).toBe(400);
      expect(curinga.data).toMatchObject({ success: false, error: 'Invalid map filters' });
    });

    it('400 `Invalid map filters` sem escopo (corpo só com país) e com filtro clínico (`.strict()`); nenhum dado devolvido', async () => {
      const semEscopo = await api.post('/api/admin/patients/map', { country: 'AR' }, { headers: admin.headers });
      expect(semEscopo.status).toBe(400);
      expect(semEscopo.data).toMatchObject({ success: false, error: 'Invalid map filters' });
      expect(semEscopo.data.data).toBeUndefined();

      const clinico = await api.post('/api/admin/patients/map', { country: 'AR', state: PROVINCIA, dependency_level: 'ALTO' }, { headers: admin.headers });
      expect(clinico.status).toBe(400);
    });

    it('401 sem token', async () => {
      expect((await api.post('/api/admin/patients/map', { country: 'AR', state: PROVINCIA })).status).toBe(401);
    });
  });
});
