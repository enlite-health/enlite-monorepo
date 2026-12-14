/**
 * Caracterização L4 (notification-service) — grupo ADMIN MENSAGERIA (3 rotas; T280 nº 105, 106, 276; card #72, T283).
 *
 *   105 PUT  /api/admin/messaging/templates/:slug        (upsert de template; sem efeito para fora)
 *   106 POST /api/admin/messaging/whatsapp/direct         (envio de template a um número; [WA])
 *   276 POST /api/admin/template-drafts/validar           (valida rascunho sem gravar; sem efeito para fora)
 *
 * HTTP real contra a API da stack de teste + Postgres real. Efeito para fora de 106 = WhatsApp: a rota usa o canal DEFAULT (Twilio), que na
 * stack NÃO tem credencial e falha fechado (502 "Twilio service not configured…"; api.twilio.com→127.0.0.1 em extra_hosts). O ramo de sucesso
 * (200 + log source=individual) não é alcançável sem credencial/porta → fica sem teste (a porta é a T287). Prova de 0 envio: dublê do
 * Periskope sem nenhuma requisição e nenhuma linha nova em whatsapp_bulk_dispatch_logs.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 105 PUT é UPSERT: slug que não existe é CRIADO (200, não 404/201).
 *   - 105 PUT sem `category` ZERA a categoria que o template já tinha (a coluna vira NULL) — o PUT é "substitui", não "atualiza o que veio".
 *   - 105 PUT APAGA o `content_sid` (o HSM aprovado pela Meta) de um template que já o tinha: a coluna volta a NULL e o envio por esse slug
 *     deixa de usar o template aprovado. Template com `content_sid` não pode ser editado por esta rota sem perder o vínculo.
 *   - 276 não recusa slug mal formado: normaliza ("BAD slug!" → `ar_bad_slug`).
 *   - 105 e 106: um `recruiter` passa (200/502); só `worker` leva 403. O comentário do router diz que editar template exigiria a célula
 *     `messaging:write`; hoje a rota roda sem ela enforçada. Quem pode disparar também reescreve o texto que todo mundo dispara.
 *   - 106 devolve o texto de configuração interna ("Please set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN…") ao cliente, e o checa ANTES de
 *     validar o slug: slug inexistente também dá 502, não 404.
 *   - 276 responde 200 com `bloqueios` preenchidos (não 422 como o `POST /template-drafts`): o status não diz se o rascunho passa.
 *
 * Massa: sintética, slugs `crl4_*`.
 */
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { staffAuth } from './helpers/staffAuth';
import { getMockToken } from './helpers';
import { startPeriskopeEnvioStub, type PeriskopeEnvioStub } from './helpers/periskopeEnvioStub';
import { limparMensageria } from './helpers/seedMensageria';

const TWILIO_AUSENTE =
  'Twilio service not configured. Please set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_WHATSAPP_NUMBER environment variables.';

describe('L4 · admin mensageria — 3 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  const pool = novoPool();
  let stub: PeriskopeEnvioStub;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  let worker: { headers: { Authorization: string } };

  beforeAll(async () => {
    stub = await startPeriskopeEnvioStub();
    admin = await staffAuth('crl4-adm-admin', 'admin');
    recruiter = await staffAuth('crl4-adm-recruiter', 'recruiter');
    const tokenWorker = await getMockToken(api, { uid: 'crl4-adm-worker', email: 'crl4-adm-worker@e2e.local', role: 'worker' });
    worker = { headers: { Authorization: `Bearer ${tokenWorker}` } };
    await limparMensageria(pool);
  });
  afterAll(async () => {
    await limparMensageria(pool);
    await stub.close();
    await pool.end();
  });
  beforeEach(() => stub.limpar());
  afterEach(() => expect(stub.calls).toHaveLength(0));

  const template = async (slug: string) =>
    (await pool.query<{ name: string; body: string; category: string | null; is_active: boolean; content_sid: string | null; created_at: Date; updated_at: Date }>(
      `SELECT name, body, category, is_active, content_sid, created_at, updated_at FROM message_templates WHERE slug = $1`, [slug])).rows[0];

  describe('T280 #105 — PUT /api/admin/messaging/templates/:slug', () => {
    const put = (slug: string, body: unknown, headers?: Record<string, string>) =>
      api.put(`/api/admin/messaging/templates/${slug}`, body, { headers });

    it('sem token → 401; worker → 403 "Staff access required"', async () => {
      const sem = await put('crl4_put_a', { name: 'N', body: 'B' });
      expect(sem.status).toBe(401);
      expect(sem.data).toEqual({ success: false, error: 'Authorization header required' });
      const w = await put('crl4_put_a', { name: 'N', body: 'B' }, worker.headers);
      expect(w.status).toBe(403);
      expect(w.data).toEqual({ success: false, error: 'Staff access required' });
      expect(await template('crl4_put_a')).toBeUndefined();
    });

    it('admin sem name ou sem body → 400 { error: "name e body são obrigatórios" } e nada gravado', async () => {
      for (const corpo of [{ name: 'N' }, { body: 'B' }, { name: '', body: 'B' }, {}]) {
        const res = await put('crl4_put_b', corpo, admin.headers);
        expect(res.status).toBe(400);
        expect(res.data).toEqual({ error: 'name e body são obrigatórios' });
      }
      expect(await template('crl4_put_b')).toBeUndefined();
    });

    it('slug que não existe → 200 e o template é CRIADO (LISTA: PUT é upsert); corpo completo e linha no banco', async () => {
      const res = await put('crl4_put_c', { name: 'Nome', body: 'Hola {{worker_name}}', category: 'utility' }, admin.headers);
      expect(res.status).toBe(200);
      expect(res.data).toEqual({
        success: true,
        data: {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/), slug: 'crl4_put_c', name: 'Nome', body: 'Hola {{worker_name}}', category: 'utility',
          isActive: true, contentSid: null, buttons: null, createdAt: expect.any(String), updatedAt: expect.any(String),
        },
      });
      expect(await template('crl4_put_c')).toMatchObject({ name: 'Nome', body: 'Hola {{worker_name}}', category: 'utility', is_active: true, content_sid: null });
    });

    it('PUT de novo no mesmo slug → 200, mesma linha (id e createdAt iguais, updatedAt avança); sem `category` a categoria vira NULL (LISTA)', async () => {
      const a = await put('crl4_put_d', { name: 'V1', body: 'um', category: 'utility' }, admin.headers);
      await new Promise((r) => setTimeout(r, 20));
      const b = await put('crl4_put_d', { name: 'V2', body: 'dois' }, admin.headers);
      expect(b.status).toBe(200);
      expect(b.data.data.id).toBe(a.data.data.id);
      expect(b.data.data.createdAt).toBe(a.data.data.createdAt);
      expect(new Date(b.data.data.updatedAt).getTime()).toBeGreaterThan(new Date(a.data.data.updatedAt).getTime());
      expect(b.data.data).toMatchObject({ name: 'V2', body: 'dois', category: null, isActive: true });
      expect((await pool.query(`SELECT count(*)::int AS n FROM message_templates WHERE slug = 'crl4_put_d'`)).rows[0].n).toBe(1);
    });

    it('isActive:false desativa; PUT seguinte sem isActive reativa; e o content_sid (HSM aprovado) é APAGADO pelo PUT (LISTA)', async () => {
      await pool.query(`INSERT INTO message_templates (slug, name, body, is_active, content_sid) VALUES ('crl4_put_e', 'X', 'x', true, 'HXfake0000000000000000000000000000')`);
      const off = await put('crl4_put_e', { name: 'X', body: 'x', isActive: false }, admin.headers);
      expect(off.status).toBe(200);
      expect(off.data.data.isActive).toBe(false);
      expect((await template('crl4_put_e')).is_active).toBe(false);
      const on = await put('crl4_put_e', { name: 'X', body: 'x' }, admin.headers);
      expect(on.data.data.isActive).toBe(true);
      expect((await template('crl4_put_e')).content_sid).toBeNull();
    });

    it('recruiter também passa → 200 (LISTA: a célula messaging:write não está enforçada)', async () => {
      const res = await put('crl4_put_f', { name: 'R', body: 'r' }, recruiter.headers);
      expect(res.status).toBe(200);
      expect(res.data.data.slug).toBe('crl4_put_f');
    });
  });

  describe('T280 #106 — POST /api/admin/messaging/whatsapp/direct', () => {
    const URL = '/api/admin/messaging/whatsapp/direct';
    const logsIndividuais = async () =>
      Number((await pool.query(`SELECT count(*) FROM whatsapp_bulk_dispatch_logs WHERE source = 'individual'`)).rows[0].count);

    it('sem token → 401; worker → 403', async () => {
      const sem = await api.post(URL, { to: '+5491100090010', templateSlug: 'crl4_x' });
      expect(sem.status).toBe(401);
      expect(sem.data).toEqual({ success: false, error: 'Authorization header required' });
      const w = await api.post(URL, { to: '+5491100090010', templateSlug: 'crl4_x' }, { headers: worker.headers });
      expect(w.status).toBe(403);
      expect(w.data).toEqual({ success: false, error: 'Staff access required' });
    });

    it('sem `to` ou sem `templateSlug` → 400 { error: "to e templateSlug são obrigatórios" }', async () => {
      for (const corpo of [{ templateSlug: 'crl4_x' }, { to: '+5491100090010' }, {}]) {
        const res = await api.post(URL, corpo, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toEqual({ error: 'to e templateSlug são obrigatórios' });
      }
    });

    it('templateSlug em branco ou que não é string → 400 { error: "templateSlug não pode ser vazio" }', async () => {
      for (const templateSlug of ['   ', 5]) {
        const res = await api.post(URL, { to: '+5491100090010', templateSlug }, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toEqual({ error: 'templateSlug não pode ser vazio' });
      }
    });

    it('corpo válido → 502 { error: "Twilio service not configured…" }, 0 envio, nenhum log novo (LISTA: devolve o texto de configuração; slug inexistente também é 502)', async () => {
      const antes = await logsIndividuais();
      const res = await api.post(URL, { to: '+5491100090010', templateSlug: 'crl4_slug_que_nao_existe' }, { headers: admin.headers });
      expect(res.status).toBe(502);
      expect(res.data).toEqual({ error: TWILIO_AUSENTE });
      expect(await logsIndividuais()).toBe(antes);
    });

    it('recruiter também chega ao envio → 502 (LISTA: só worker é barrado)', async () => {
      const res = await api.post(URL, { to: '+5491100090010', templateSlug: 'crl4_x' }, { headers: recruiter.headers });
      expect(res.status).toBe(502);
      expect(res.data).toEqual({ error: TWILIO_AUSENTE });
    });
  });

  describe('T280 #276 — POST /api/admin/template-drafts/validar', () => {
    const URL = '/api/admin/template-drafts/validar';
    const corpo = (over: Record<string, unknown> = {}) => ({
      slug: 'crl4_v', name: 'Validar', category: 'UTILITY', language: 'es-AR',
      body: 'Hola {{worker_name}}, te esperamos para el caso {{case_number}}, gracias.', ...over,
    });
    const contagens = async () => ({
      drafts: Number((await pool.query(`SELECT count(*) FROM message_template_drafts`)).rows[0].count),
      templates: Number((await pool.query(`SELECT count(*) FROM message_templates`)).rows[0].count),
    });

    it('sem token → 401; worker → 403 "Staff access required"; recruiter → 403 "Admin access required"', async () => {
      const sem = await api.post(URL, corpo());
      expect(sem.status).toBe(401);
      expect(sem.data).toEqual({ success: false, error: 'Authorization header required' });
      const w = await api.post(URL, corpo(), { headers: worker.headers });
      expect(w.status).toBe(403);
      expect(w.data).toEqual({ success: false, error: 'Staff access required' });
      const r = await api.post(URL, corpo(), { headers: recruiter.headers });
      expect(r.status).toBe(403);
      expect(r.data).toEqual({ success: false, error: 'Admin access required' });
    });

    it('payload sem campo obrigatório, categoria ou idioma inválidos, name vazio → 400 { success:false, error:"payload_invalido" }', async () => {
      for (const c of [{ body: '{{1}}{{2}}' }, {}, corpo({ category: 'NOPE' }), corpo({ language: 'fr' }), corpo({ name: '' })]) {
        const res = await api.post(URL, c, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toEqual({ success: false, error: 'payload_invalido' });
      }
    });

    it('rascunho bom → 200 com bloqueios vazios e o aviso de baja; slug ganha o prefixo do idioma (ar_)', async () => {
      const res = await api.post(URL, corpo(), { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({
        success: true,
        data: { slug: 'ar_crl4_v', bloqueios: [], avisos: [{ campo: 'body', regra: 'sem_clausula_de_baja', gravidade: 'aviso' }] },
      });
    });

    it('slug mal formado não é recusado: é normalizado em silêncio ("BAD slug!" → "ar_bad_slug") — LISTA', async () => {
      const res = await api.post(URL, corpo({ slug: 'BAD slug!' }), { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.data.slug).toBe('ar_bad_slug');
    });

    it('pt-BR ganha o prefixo br_ e, com cláusula de baja, não tem aviso', async () => {
      const res = await api.post(URL, corpo({
        language: 'pt-BR', body: 'Hola {{worker_name}}, mensaje para el caso {{case_number}}, si no queres recibir mas escribi BAJA, gracias.',
      }), { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { slug: 'br_crl4_v', bloqueios: [], avisos: [] } });
    });

    it('regras violadas → 200 (LISTA: não é 422) com cada bloqueio nomeado, e NADA é gravado', async () => {
      const antes = await contagens();
      const res = await api.post(URL, corpo({ body: '{{1}}{{2}}' }), { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(res.data.data.bloqueios).toEqual([
        { campo: 'body', regra: 'placeholder_posicional', gravidade: 'bloqueia', token: '1' },
        { campo: 'body', regra: 'placeholder_posicional', gravidade: 'bloqueia', token: '2' },
        { campo: 'body', regra: 'placeholder_no_inicio', gravidade: 'bloqueia' },
        { campo: 'body', regra: 'placeholder_no_fim', gravidade: 'bloqueia' },
        { campo: 'body', regra: 'placeholders_adjacentes', gravidade: 'bloqueia' },
      ]);
      expect(await contagens()).toEqual(antes);
    });
  });
});
