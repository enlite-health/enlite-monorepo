/**
 * Caracterização L1 (patient-service) — CATÁLOGOS do piloto D944: papéis de chat, motivos de saída do serviço e guardias
 * predefinidas (10 rotas; card #42a, S42.dev.6; rota 114, DELETE chat-roles, já está em `caracterizacao-l1-paciente-admin`).
 *
 *   GET    /api/admin/patient-chat-roles
 *   POST   /api/admin/patient-chat-roles
 *   GET    /api/admin/therapeutic-catalogs/service-exit-reasons
 *   POST   /api/admin/therapeutic-catalogs/service-exit-reasons
 *   PATCH  /api/admin/therapeutic-catalogs/service-exit-reasons/:itemId
 *   GET    /api/admin/therapeutic-catalogs/service-exit-reasons/options
 *   GET    /api/admin/therapeutic-catalogs/service-shift-templates
 *   POST   /api/admin/therapeutic-catalogs/service-shift-templates
 *   PATCH  /api/admin/therapeutic-catalogs/service-shift-templates/:itemId
 *   GET    /api/admin/therapeutic-catalogs/service-shift-templates/options
 *
 * Grava o que as rotas FAZEM HOJE no monólito, para o patient-service passar no mesmo teste: status, corpo, efeito no banco.
 * HTTP real contra a API da stack de teste (token mock de staff), Postgres real, nenhum mock de dado. Só vocabulário de catálogo
 * (rótulos sintéticos `Crlcat …`, papéis `CRC_*`): nenhum dado de paciente, nenhum texto clínico.
 * Efeitos para fora: NENHUM — as rotas só leem/escrevem `patient_chat_roles`, `service_exit_reasons` e `service_shift_templates(+_items)`.
 *
 * Os catálogos de itens (`therapeutic-catalogs/*`) respondem a escrita com `untilEnforced: admin`; as leituras são de staff.
 * A suíte 'permission' dessas rotas (célula por célula) já vive em `service-exit-reasons-catalog` e `service-shift-templates-catalog`.
 */
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const PAPEIS = '/api/admin/patient-chat-roles';
const MOTIVOS = '/api/admin/therapeutic-catalogs/service-exit-reasons';
const GUARDIAS = '/api/admin/therapeutic-catalogs/service-shift-templates';
const P = 'Crlcat ';

describe('L1 · patient · catálogos (papéis de chat, motivos de saída, guardias) — 10 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;

  const lerPapel = async (code: string) =>
    (await pool.query(`SELECT code, label_es, label_pt_br, is_exclusive, display_order, is_active, match_keywords FROM patient_chat_roles WHERE code = $1`, [code])).rows[0] ?? null;
  const contar = async (tabela: 'service_exit_reasons' | 'service_shift_templates', label: string): Promise<number> =>
    (await pool.query(`SELECT 1 FROM ${tabela} WHERE label = $1`, [label])).rowCount ?? 0;
  const itensDaGuardia = async (id: string) =>
    (await pool.query<{ s: string; d: number }>(
      `SELECT to_char(start_time, 'HH24:MI') AS s, duration_minutes AS d FROM service_shift_template_items WHERE template_id = $1 ORDER BY start_time`, [id],
    )).rows;
  const semearPapel = (code: string, ativo: boolean) =>
    pool.query(
      `INSERT INTO patient_chat_roles (code, label_es, label_pt_br, is_exclusive, display_order, is_active, match_keywords)
       VALUES ($1, 'Rol sintetico', 'Papel sintetico', true, 9000, $2, ARRAY['crlcat']::text[])`,
      [code, ativo],
    );

  async function limpar(): Promise<void> {
    await pool.query(`DELETE FROM patient_chat_roles WHERE code LIKE 'CRC\\_%'`);
    await pool.query(`DELETE FROM service_shift_template_items WHERE template_id IN (SELECT id FROM service_shift_templates WHERE label LIKE $1)`, [`${P}%`]);
    await pool.query(`DELETE FROM service_shift_templates WHERE label LIKE $1`, [`${P}%`]);
    await pool.query(`DELETE FROM service_exit_reasons WHERE label LIKE $1`, [`${P}%`]);
  }

  /** Cria um item pela API como admin e devolve o `data`. */
  async function criar(base: string, body: object) {
    const r = await api.post(base, body, { headers: admin.headers });
    expect(r.status).toBe(201);
    return r.data.data;
  }

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crc-admin', 'admin');
    recruiter = await staffAuth('crc-recruiter', 'recruiter');
    await limpar();
  });
  afterAll(async () => {
    try { await limpar(); } finally { await pool.end(); }
  });

  // ── patient-chat-roles ────────────────────────────────────────────────────────────────────────────────────────────

  describe('GET /api/admin/patient-chat-roles', () => {
    it('staff: 200 `{ success, data: { roles } }` só com os ativos, sem `usage`; com `includeInactive=true` traz os inativos e `usage`', async () => {
      await semearPapel('CRC_LISTA_ON', true);
      await semearPapel('CRC_LISTA_OFF', false);

      for (const quem of [admin, recruiter]) {
        const res = await api.get(PAPEIS, { headers: quem.headers });
        expect(res.status).toBe(200);
        expect(res.data.success).toBe(true);
        const codes: string[] = res.data.data.roles.map((r: { code: string }) => r.code);
        expect(codes).toContain('CRC_LISTA_ON');
        expect(codes).not.toContain('CRC_LISTA_OFF');
        expect(res.data.data).not.toHaveProperty('usage');
        expect(res.data.data.roles.find((r: { code: string }) => r.code === 'CRC_LISTA_ON')).toEqual({
          code: 'CRC_LISTA_ON', labelEs: 'Rol sintetico', labelPtBr: 'Papel sintetico', isExclusive: true, displayOrder: 9000, isActive: true, matchKeywords: ['crlcat'],
        });
      }

      const todos = await api.get(`${PAPEIS}?includeInactive=true`, { headers: admin.headers });
      expect(todos.status).toBe(200);
      const todosCodes: string[] = todos.data.data.roles.map((r: { code: string }) => r.code);
      expect(todosCodes).toEqual(expect.arrayContaining(['CRC_LISTA_ON', 'CRC_LISTA_OFF']));
      expect(todos.data.data).toHaveProperty('usage');
    });

    it('400 `Invalid query` para valor fora de true/false e para chave desconhecida (`.strict()`); 401 sem token', async () => {
      for (const qs of ['?includeInactive=talvez', '?cor=azul']) {
        const res = await api.get(`${PAPEIS}${qs}`, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid query' });
      }
      expect((await api.get(PAPEIS)).status).toBe(401);
    });
  });

  describe('POST /api/admin/patient-chat-roles', () => {
    it('201 `{ success, data: papel }` com os defaults (exclusivo, ordem 0, ativo, sem palavras) e a linha no banco', async () => {
      const res = await api.post(PAPEIS, { code: 'CRC_NOVO', labelEs: 'Rol nuevo', labelPtBr: 'Papel novo' }, { headers: admin.headers });

      expect(res.status).toBe(201);
      expect(res.data).toEqual({
        success: true,
        data: { code: 'CRC_NOVO', labelEs: 'Rol nuevo', labelPtBr: 'Papel novo', isExclusive: true, displayOrder: 0, isActive: true, matchKeywords: [] },
      });
      expect(await lerPapel('CRC_NOVO')).toMatchObject({ label_es: 'Rol nuevo', label_pt_br: 'Papel novo', is_exclusive: true, display_order: 0, is_active: true, match_keywords: [] });
    });

    it('as palavras de desempate são normalizadas (minúsculas, sem acento/pontuação, uma por token, sem repetição)', async () => {
      const res = await api.post(
        PAPEIS,
        { code: 'CRC_KW', labelEs: 'Rol kw', labelPtBr: 'Papel kw', isExclusive: false, displayOrder: 7, matchKeywords: ['Obra Social!', 'SOCIAL', 'Fliá'] },
        { headers: admin.headers },
      );
      expect(res.status).toBe(201);
      expect(res.data.data).toMatchObject({ isExclusive: false, displayOrder: 7, matchKeywords: ['obra', 'social', 'flia'] });
      expect((await lerPapel('CRC_KW')).match_keywords).toEqual(['obra', 'social', 'flia']);
    });

    it('409 `CHAT_ROLE_ALREADY_EXISTS` com o código em `details`, e o papel existente não muda', async () => {
      await semearPapel('CRC_DUP', true);
      const res = await api.post(PAPEIS, { code: 'CRC_DUP', labelEs: 'Outro', labelPtBr: 'Outro' }, { headers: admin.headers });
      expect(res.status).toBe(409);
      expect(res.data).toEqual({ success: false, error: 'Chat role already exists', code: 'CHAT_ROLE_ALREADY_EXISTS', details: { code: 'CRC_DUP' } });
      expect((await lerPapel('CRC_DUP')).label_es).toBe('Rol sintetico');
    });

    it('400 `Invalid body` sem escrita: código fora da forma, campo obrigatório ausente, campo desconhecido', async () => {
      const ruins = [
        { code: 'bad-code', labelEs: 'x', labelPtBr: 'x' },
        { code: 'CRC_BAD', labelEs: 'x' },
        { code: 'CRC_BAD', labelEs: 'x', labelPtBr: 'x', cor: 'vermelho' },
      ];
      for (const body of ruins) {
        const res = await api.post(PAPEIS, body, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
      }
      expect(await lerPapel('CRC_BAD')).toBeNull();
    });

    it('403 para staff que não é admin (`Admin access required`) sem criar nada; 401 sem token', async () => {
      const res = await api.post(PAPEIS, { code: 'CRC_403', labelEs: 'x', labelPtBr: 'x' }, { headers: recruiter.headers });
      expect(res.status).toBe(403);
      expect(res.data).toMatchObject({ success: false, error: 'Admin access required' });
      expect(await lerPapel('CRC_403')).toBeNull();
      expect((await api.post(PAPEIS, { code: 'CRC_403', labelEs: 'x', labelPtBr: 'x' })).status).toBe(401);
    });
  });

  // ── service-exit-reasons ──────────────────────────────────────────────────────────────────────────────────────────

  describe('POST /api/admin/therapeutic-catalogs/service-exit-reasons', () => {
    it('201 `{ success, data: item }` ativo, com `code` igual ao `id` (trigger) e a linha no banco', async () => {
      const item = await criar(MOTIVOS, { label: `${P}motivo novo` });
      expect(item).toMatchObject({ label: `${P}motivo novo`, active: true });
      expect(item.code).toBe(item.id);
      const db = await pool.query(`SELECT code, active FROM service_exit_reasons WHERE id = $1`, [item.id]);
      expect(db.rows[0]).toEqual({ code: item.id, active: true });
    });

    it('409 `catalog_label_taken` para rótulo repetido entre ativos (caixa e espaços ignorados); nada novo no banco', async () => {
      await criar(MOTIVOS, { label: `${P}motivo dup` });
      const res = await api.post(MOTIVOS, { label: `  ${P.toLowerCase()}MOTIVO DUP ` }, { headers: admin.headers });
      expect(res.status).toBe(409);
      expect(res.data).toMatchObject({ success: false, code: 'catalog_label_taken' });
      expect((await pool.query(`SELECT 1 FROM service_exit_reasons WHERE lower(label) = $1`, [`${P.toLowerCase()}motivo dup`])).rowCount).toBe(1);
    });

    it('400 `Invalid body` (só NOMES de campo em `details.fields`) para rótulo ausente ou campo desconhecido', async () => {
      const sem = await api.post(MOTIVOS, {}, { headers: admin.headers });
      expect(sem.status).toBe(400);
      expect(sem.data).toEqual({ success: false, error: 'Invalid body', details: { fields: ['label'] } });
      const extra = await api.post(MOTIVOS, { label: `${P}motivo extra`, cor: 'azul' }, { headers: admin.headers });
      expect(extra.status).toBe(400);
      expect(extra.data).toMatchObject({ success: false, error: 'Invalid body' });
      expect(await contar('service_exit_reasons', `${P}motivo extra`)).toBe(0);
    });

    it('403 para staff que não é admin sem criar nada; 401 sem token', async () => {
      const res = await api.post(MOTIVOS, { label: `${P}motivo 403` }, { headers: recruiter.headers });
      expect(res.status).toBe(403);
      expect(await contar('service_exit_reasons', `${P}motivo 403`)).toBe(0);
      expect((await api.post(MOTIVOS, { label: `${P}motivo 403` })).status).toBe(401);
    });
  });

  describe('PATCH /api/admin/therapeutic-catalogs/service-exit-reasons/:itemId', () => {
    it('200 troca o rótulo sem mexer no `code`; `active:false` desativa; grava no banco', async () => {
      const item = await criar(MOTIVOS, { label: `${P}motivo patch` });

      const renomeado = await api.patch(`${MOTIVOS}/${item.id}`, { label: `${P}motivo patch editado` }, { headers: admin.headers });
      expect(renomeado.status).toBe(200);
      expect(renomeado.data.data).toMatchObject({ id: item.id, code: item.code, label: `${P}motivo patch editado`, active: true });

      const off = await api.patch(`${MOTIVOS}/${item.id}`, { active: false }, { headers: admin.headers });
      expect(off.status).toBe(200);
      expect(off.data.data.active).toBe(false);
      expect((await pool.query(`SELECT label, active FROM service_exit_reasons WHERE id = $1`, [item.id])).rows[0]).toEqual({ label: `${P}motivo patch editado`, active: false });
    });

    it('404 `Catalog item not found` para UUID inexistente; 400 `Invalid params` para id que não é UUID; 400 `Invalid body` para patch vazio', async () => {
      const nao = await api.patch(`${MOTIVOS}/${UUID_INEXISTENTE}`, { label: `${P}motivo fantasma` }, { headers: admin.headers });
      expect(nao.status).toBe(404);
      expect(nao.data).toEqual({ success: false, error: 'Catalog item not found' });

      const forma = await api.patch(`${MOTIVOS}/nao-e-uuid`, { label: `${P}motivo forma` }, { headers: admin.headers });
      expect(forma.status).toBe(400);
      expect(forma.data).toEqual({ success: false, error: 'Invalid params' });

      const item = await criar(MOTIVOS, { label: `${P}motivo vazio` });
      const vazio = await api.patch(`${MOTIVOS}/${item.id}`, {}, { headers: admin.headers });
      expect(vazio.status).toBe(400);
      expect(vazio.data).toMatchObject({ success: false, error: 'Invalid body' });
    });

    it('403 para staff que não é admin e o rótulo não muda; 401 sem token', async () => {
      const item = await criar(MOTIVOS, { label: `${P}motivo patch 403` });
      const res = await api.patch(`${MOTIVOS}/${item.id}`, { label: `${P}hackeado` }, { headers: recruiter.headers });
      expect(res.status).toBe(403);
      expect((await pool.query(`SELECT label FROM service_exit_reasons WHERE id = $1`, [item.id])).rows[0].label).toBe(`${P}motivo patch 403`);
      expect((await api.patch(`${MOTIVOS}/${item.id}`, { label: `${P}x` })).status).toBe(401);
    });
  });

  describe('GET /api/admin/therapeutic-catalogs/service-exit-reasons (+ /options)', () => {
    it('lista: 200 `{ success, data: { kind, items } }` só com ativos; `includeInactive=true` traz os desativados; staff lê', async () => {
      const on = await criar(MOTIVOS, { label: `${P}motivo lista on` });
      const off = await criar(MOTIVOS, { label: `${P}motivo lista off` });
      await api.patch(`${MOTIVOS}/${off.id}`, { active: false }, { headers: admin.headers });

      for (const quem of [admin, recruiter]) {
        const res = await api.get(MOTIVOS, { headers: quem.headers });
        expect(res.status).toBe(200);
        expect(res.data.success).toBe(true);
        expect(res.data.data.kind).toBe('service-exit-reasons');
        const ids: string[] = res.data.data.items.map((i: { id: string }) => i.id);
        expect(ids).toContain(on.id);
        expect(ids).not.toContain(off.id);
      }
      const base = await api.get(MOTIVOS, { headers: admin.headers });
      expect(base.data.data.items.map((i: { code: string }) => i.code)).toContain('OTHER');

      const todos = await api.get(`${MOTIVOS}?includeInactive=true`, { headers: admin.headers });
      expect(todos.data.data.items.map((i: { id: string }) => i.id)).toEqual(expect.arrayContaining([on.id, off.id]));
      expect(todos.data.data.items.find((i: { id: string }) => i.id === off.id)).toMatchObject({ code: off.id, label: `${P}motivo lista off`, active: false });
      expect((await api.get(MOTIVOS)).status).toBe(401);
    });

    it('options: 200 `{ success, data: { items: [{ code, label }] } }` só ativos, na ordem `sort_order, lower(label)`; 401 sem token', async () => {
      const on = await criar(MOTIVOS, { label: `${P}motivo opcao on` });
      const off = await criar(MOTIVOS, { label: `${P}motivo opcao off` });
      await api.patch(`${MOTIVOS}/${off.id}`, { active: false }, { headers: admin.headers });

      const res = await api.get(`${MOTIVOS}/options`, { headers: recruiter.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const items: Array<{ code: string; label: string }> = res.data.data.items;
      for (const i of items) expect(Object.keys(i).sort()).toEqual(['code', 'label']);
      expect(items.map((i) => i.code)).toContain(on.code);
      expect(items.map((i) => i.code)).not.toContain(off.code);
      const esperado = await pool.query<{ code: string }>(`SELECT code FROM service_exit_reasons WHERE active ORDER BY sort_order, lower(label)`);
      expect(items.map((i) => i.code)).toEqual(esperado.rows.map((r) => r.code));
      expect((await api.get(`${MOTIVOS}/options`)).status).toBe(401);
    });
  });

  // ── service-shift-templates ───────────────────────────────────────────────────────────────────────────────────────

  describe('POST /api/admin/therapeutic-catalogs/service-shift-templates', () => {
    it('201 com `code` igual ao `id`; os turnos vão para o banco e a lista os devolve em ordem de horário', async () => {
      const g = await criar(GUARDIAS, { label: `${P}guardia nova`, items: [{ startTime: '20:00', durationMinutes: 720 }, { startTime: '08:00', durationMinutes: 720 }] });
      expect(g).toMatchObject({ label: `${P}guardia nova`, active: true });
      expect(g.code).toBe(g.id);
      expect(await itensDaGuardia(g.id)).toEqual([{ s: '08:00', d: 720 }, { s: '20:00', d: 720 }]);

      const lista = await api.get(GUARDIAS, { headers: admin.headers });
      expect(lista.data.data.items.find((i: { id: string }) => i.id === g.id).items).toEqual([
        { startTime: '08:00', durationMinutes: 720 }, { startTime: '20:00', durationMinutes: 720 },
      ]);
    });

    it('422 `SHIFT_TEMPLATE_ITEMS_OVERLAP` com turnos sobrepostos, e nada é criado', async () => {
      const res = await api.post(GUARDIAS, { label: `${P}guardia sobreposta`, items: [{ startTime: '08:00', durationMinutes: 480 }, { startTime: '10:00', durationMinutes: 60 }] }, { headers: admin.headers });
      expect(res.status).toBe(422);
      expect(res.data).toEqual({ success: false, error: 'Shift template items overlap', code: 'SHIFT_TEMPLATE_ITEMS_OVERLAP' });
      expect(await contar('service_shift_templates', `${P}guardia sobreposta`)).toBe(0);
    });

    it('409 `catalog_label_taken` para rótulo repetido entre ativas', async () => {
      await criar(GUARDIAS, { label: `${P}guardia dup`, items: [{ startTime: '08:00', durationMinutes: 60 }] });
      const res = await api.post(GUARDIAS, { label: `${P}guardia dup`, items: [{ startTime: '09:00', durationMinutes: 60 }] }, { headers: admin.headers });
      expect(res.status).toBe(409);
      expect(res.data).toMatchObject({ success: false, error: 'An active item with this label already exists', code: 'catalog_label_taken' });
    });

    it('400 `Invalid body` para lista de turnos vazia, rótulo ausente ou campo desconhecido', async () => {
      for (const body of [{ label: `${P}guardia vazia`, items: [] }, { items: [{ startTime: '08:00', durationMinutes: 60 }] }, { label: `${P}guardia extra`, items: [{ startTime: '08:00', durationMinutes: 60 }], cor: 'azul' }]) {
        const res = await api.post(GUARDIAS, body, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
      }
      expect(await contar('service_shift_templates', `${P}guardia vazia`)).toBe(0);
    });

    it('403 para staff que não é admin sem criar nada; 401 sem token', async () => {
      const body = { label: `${P}guardia 403`, items: [{ startTime: '08:00', durationMinutes: 60 }] };
      expect((await api.post(GUARDIAS, body, { headers: recruiter.headers })).status).toBe(403);
      expect(await contar('service_shift_templates', `${P}guardia 403`)).toBe(0);
      expect((await api.post(GUARDIAS, body)).status).toBe(401);
    });
  });

  describe('PATCH /api/admin/therapeutic-catalogs/service-shift-templates/:itemId', () => {
    it('200 troca rótulo e, com `items` presente, SUBSTITUI os turnos; `active:false` desativa', async () => {
      const g = await criar(GUARDIAS, { label: `${P}guardia patch`, items: [{ startTime: '08:00', durationMinutes: 360 }] });

      const res = await api.patch(`${GUARDIAS}/${g.id}`, { label: `${P}guardia patch editada`, items: [{ startTime: '12:00', durationMinutes: 240 }, { startTime: '18:00', durationMinutes: 120 }] }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.data).toMatchObject({ id: g.id, code: g.code, label: `${P}guardia patch editada`, active: true });
      expect(await itensDaGuardia(g.id)).toEqual([{ s: '12:00', d: 240 }, { s: '18:00', d: 120 }]);

      const off = await api.patch(`${GUARDIAS}/${g.id}`, { active: false }, { headers: admin.headers });
      expect(off.status).toBe(200);
      expect(off.data.data.active).toBe(false);
      expect(await itensDaGuardia(g.id)).toEqual([{ s: '12:00', d: 240 }, { s: '18:00', d: 120 }]);
    });

    it('422 com turnos sobrepostos e os turnos antigos ficam intactos (relidos do banco)', async () => {
      const g = await criar(GUARDIAS, { label: `${P}guardia patch 422`, items: [{ startTime: '08:00', durationMinutes: 360 }, { startTime: '14:00', durationMinutes: 360 }] });
      const res = await api.patch(`${GUARDIAS}/${g.id}`, { items: [{ startTime: '08:00', durationMinutes: 600 }, { startTime: '14:00', durationMinutes: 360 }] }, { headers: admin.headers });
      expect(res.status).toBe(422);
      expect(res.data).toMatchObject({ success: false, code: 'SHIFT_TEMPLATE_ITEMS_OVERLAP' });
      expect(await itensDaGuardia(g.id)).toEqual([{ s: '08:00', d: 360 }, { s: '14:00', d: 360 }]);
    });

    it('404 `Shift template not found`; 400 `Invalid params` para id que não é UUID; 400 `Invalid body` para patch vazio', async () => {
      const nao = await api.patch(`${GUARDIAS}/${UUID_INEXISTENTE}`, { label: `${P}guardia fantasma` }, { headers: admin.headers });
      expect(nao.status).toBe(404);
      expect(nao.data).toEqual({ success: false, error: 'Shift template not found' });

      const forma = await api.patch(`${GUARDIAS}/nao-e-uuid`, { label: `${P}guardia forma` }, { headers: admin.headers });
      expect(forma.status).toBe(400);
      expect(forma.data).toEqual({ success: false, error: 'Invalid params' });

      const g = await criar(GUARDIAS, { label: `${P}guardia patch vazio`, items: [{ startTime: '08:00', durationMinutes: 60 }] });
      const vazio = await api.patch(`${GUARDIAS}/${g.id}`, {}, { headers: admin.headers });
      expect(vazio.status).toBe(400);
      expect(vazio.data).toMatchObject({ success: false, error: 'Invalid body' });
    });

    it('403 para staff que não é admin e a guardia não muda; 401 sem token', async () => {
      const g = await criar(GUARDIAS, { label: `${P}guardia patch 403`, items: [{ startTime: '08:00', durationMinutes: 60 }] });
      expect((await api.patch(`${GUARDIAS}/${g.id}`, { label: `${P}hackeada` }, { headers: recruiter.headers })).status).toBe(403);
      expect((await pool.query(`SELECT label FROM service_shift_templates WHERE id = $1`, [g.id])).rows[0].label).toBe(`${P}guardia patch 403`);
      expect((await api.patch(`${GUARDIAS}/${g.id}`, { label: `${P}x` })).status).toBe(401);
    });
  });

  describe('GET /api/admin/therapeutic-catalogs/service-shift-templates (+ /options)', () => {
    it('lista: 200 `{ success, data: { kind, items } }` só ativas, com os turnos; `includeInactive=true` traz as desativadas; staff lê', async () => {
      const on = await criar(GUARDIAS, { label: `${P}guardia lista on`, items: [{ startTime: '08:00', durationMinutes: 480 }] });
      const off = await criar(GUARDIAS, { label: `${P}guardia lista off`, items: [{ startTime: '08:00', durationMinutes: 480 }] });
      await api.patch(`${GUARDIAS}/${off.id}`, { active: false }, { headers: admin.headers });

      for (const quem of [admin, recruiter]) {
        const res = await api.get(GUARDIAS, { headers: quem.headers });
        expect(res.status).toBe(200);
        expect(res.data.success).toBe(true);
        expect(res.data.data.kind).toBe('service-shift-templates');
        const ids: string[] = res.data.data.items.map((i: { id: string }) => i.id);
        expect(ids).toContain(on.id);
        expect(ids).not.toContain(off.id);
      }
      const todos = await api.get(`${GUARDIAS}?includeInactive=true`, { headers: admin.headers });
      expect(todos.data.data.items.find((i: { id: string }) => i.id === off.id)).toMatchObject({ active: false, items: [{ startTime: '08:00', durationMinutes: 480 }] });
      expect((await api.get(GUARDIAS)).status).toBe(401);
    });

    it('options: 200 `{ success, data: { items } }` (sem `kind`) só ativas e com os turnos; 401 sem token', async () => {
      const on = await criar(GUARDIAS, { label: `${P}guardia opcao on`, items: [{ startTime: '09:00', durationMinutes: 300 }] });
      const off = await criar(GUARDIAS, { label: `${P}guardia opcao off`, items: [{ startTime: '09:00', durationMinutes: 300 }] });
      await api.patch(`${GUARDIAS}/${off.id}`, { active: false }, { headers: admin.headers });

      const res = await api.get(`${GUARDIAS}/options`, { headers: recruiter.headers });
      expect(res.status).toBe(200);
      expect(res.data.data).not.toHaveProperty('kind');
      const items: Array<{ id: string; items: unknown }> = res.data.data.items;
      expect(items.map((i) => i.id)).toContain(on.id);
      expect(items.map((i) => i.id)).not.toContain(off.id);
      expect(items.find((i) => i.id === on.id)?.items).toEqual([{ startTime: '09:00', durationMinutes: 300 }]);
      expect((await api.get(`${GUARDIAS}/options`)).status).toBe(401);
    });
  });
});
