/**
 * Caracterização L4 (notification-service) — grupo ROTAS QUE FALTAVAM (6 rotas; card #72, T283).
 *
 *   POST /api/admin/messaging/whatsapp/vacancy-match         (convite de match de vaga a um prestador; template decidido pelo status)
 *   POST /api/admin/notifications/:id/read                   (marcar UMA notificação in-app como lida)
 *   POST /api/admin/template-drafts/:id/submit               (submeter o rascunho de template à Twilio/Meta — irreversível)
 *   POST /api/internal/bulk-dispatch/process                 (Cloud Scheduler diário: lembrete a prestador com cadastro incompleto)
 *   POST /api/internal/bulk-dispatch/talentum-incomplete     (Cloud Scheduler diário: lembrete a prestador com pré-triagem Talentum parada)
 *   POST /api/internal/events/sweep-safe                     (Cloud Scheduler: varre domain_events pendentes SÓ do allowlist)
 *
 * HTTP real contra a API da stack de teste + Postgres real, nenhum mock de dado. Massa sintética (prefixo `crl4nf`), sem PII, sem texto clínico.
 *
 * Efeito para fora (stub na porta): WhatsApp. Os prestadores semeados usam `messaging_channel = 'periskope'`, e o contêiner da API aponta
 * `PERISKOPE_BASE_URL` para o `periskopeEnvioStub` que este teste sobe no host (`PERISKOPE_STUB_PORT`, default 9911): cada envio fica em
 * `stub.calls`. O canal `twilio` (o default do prestador) é gravado SEM credencial na stack de teste: o envio falha antes de sair (502 / `error`).
 * Prova de 0 canal externo: (1) `espiarSockets()` no processo do teste exige 0 destino fora de loopback, conferido ao fim de CADA uma das rotas que enviam
 * (vacancy-match, bulk-dispatch/process, talentum-incomplete, sweep-safe) — o espião só enxerga o processo jest; o lado do contêiner da API é coberto por
 * `extra_hosts` (docker-compose.test.yml, hosts de terceiro → 127.0.0.1) e pelo passo `rede-bloqueada.controle` do backend-e2e.yml; (2) o stub é o ÚNICO destino de envio
 * (`calls` lista cada POST); (3) o submit de template (Twilio Content API) é gravado no estado `desligado` — `content_sid` e `submitted_at` continuam
 * NULL no banco, e a tabela de saída (`messaging_outbox`) não ganha linha de nenhuma destas rotas.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - bulk-dispatch/process: o `dryRun` devolve `details[]` com o TELEFONE em claro e `status: 'sent'` para quem NÃO foi enviado; o corpo do dry-run
 *     diz "sent" sem enviar nada (o `sent` agregado é 0).
 *   - bulk-dispatch/process: devolve 200 `success:true` mesmo quando TODOS os envios falham (cada falha vai para `errors` e para o `details`).
 *   - bulk-dispatch/talentum-incomplete: NÃO tem `dryRun` — o corpo é ignorado; mandar `{ dryRun: true }` NÃO poupa o envio: a rota percorre os elegíveis e chama o canal de cada um
 *     (os de teste vão ao stub do Periskope; quem tem canal `twilio` falha por falta de credencial, antes de qualquer rede).
 *   - events/sweep-safe: `limit` vale POR EVENTO do allowlist (3 eventos × limit), não no total; o `processed` conta só `processed`, e a resposta
 *     não diz se algum evento ficou `failed`.
 *   - notifications/:id/read: notificação alheia e inexistente dão o MESMO 404 (anti-enumeração); marcar de novo é 200 e NÃO move o `read_at`.
 *   - vacancy-match: sem credencial Twilio o convite de quem tem canal `twilio` é 502 `{ error }` e NADA é gravado (sem log, sem `messaged_at`).
 *   - template-drafts/:id/submit: com o rascunho existente a resposta é 503 `submissao_indisponivel` (desligado), mas os ramos 409 `ja_submetido`, 422 `regras` e 502 `twilio_falhou`
 *     NÃO foram exercitados: a submissão fica desligada na stack de teste e ligar exige a Twilio Content API (sem porta, T287) — fora desta caracterização.
 */
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, headersInternos, UUID_INEXISTENTE, UUID_RE } from './helpers/caracterizacaoL1';
import { espiarSockets, headersPrestador } from './helpers/caracterizacaoL5';
import { startPeriskopeEnvioStub, type PeriskopeEnvioStub } from './helpers/periskopeEnvioStub';
import { seedPrestador, seedTemplate } from './helpers/seedMensageria';
import { setWorkerStatusForTest } from './helpers/setWorkerStatusForTest';

const TAG = `crl4nf${Date.now()}`;
const TEMPLATES = ['ar_vacancy_match_complete', 'ar_vacancy_match_incomplete', 'complete_register_ofc', 'talentum_incomplete_reminder'];

describe('L4 · notification — 6 rotas que faltavam (caracterização pela borda, WhatsApp stub)', () => {
  const api = clienteApi();
  let pool: Pool;
  let stub: PeriskopeEnvioStub;
  let sockets: ReturnType<typeof espiarSockets>;
  /** Prova por rota: o espião é cumulativo desde o `beforeAll`, então 0 fora de loopback aqui vale para tudo que rodou até esta rota. */
  const provaSemHostExterno = (rota: string): void => {
    const unicos = [...new Set(sockets.destinos)];
    process.stdout.write(`[espiarSockets] ${rota}: conexoes=${sockets.destinos.length} destinos=${JSON.stringify(unicos)} foraDeLoopback=${JSON.stringify(sockets.foraDeLoopback())}\n`);
    expect(sockets.destinos.length).toBeGreaterThan(0);
    expect(sockets.foraDeLoopback()).toEqual([]);
  };
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  const templatesSemeados: string[] = [];
  const workers: string[] = [];
  const vagas: string[] = [];
  let seq = 0;

  const digitos = (phone: string | null): string => (phone ?? '').replace(/\D/g, '');
  const enviosPara = (phone: string | null) => stub.envios().filter((c) => c.body.includes(digitos(phone)));
  const n = async (sql: string, params: unknown[]): Promise<number> => (await pool.query<{ n: number }>(sql, params)).rows[0].n;

  async function semearVaga(): Promise<string> {
    const vn = (await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn")).rows[0].vn;
    const id = (
      await pool.query<{ id: string }>(
        `INSERT INTO job_postings (vacancy_number, case_number, title, status, country, is_draft, is_test) VALUES ($1, $2, $3, 'SEARCHING', 'AR', false, true) RETURNING id`,
        [vn, 97000 + parseInt(vn, 10), `${TAG} vaga ${vn}`],
      )
    ).rows[0].id;
    vagas.push(id);
    return id;
  }

  async function semearPrestadorN(o: { canal?: 'periskope' | 'twilio'; status?: string; isTest?: boolean; phone?: string | null } = {}): Promise<{ id: string; phone: string | null }> {
    const p = await seedPrestador(pool, `${TAG}-${++seq}`, { canal: o.canal, isTest: o.isTest, phone: o.phone });
    workers.push(p.id);
    if (o.status) await setWorkerStatusForTest(pool, p.id, o.status);
    return p;
  }

  /** `bulk-dispatch/process` ordena por id e só tem `limit`: ids com prefixo zero ficam nas primeiras posições, e o envio (ao stub, nunca a canal real) fica limitado aos 2 do teste. */
  async function idPrimeiro(p: { id: string }): Promise<void> {
    const novo = `00000000-0000-4000-8000-${(Date.now() % 1e6).toString(16).padStart(6, '0')}${(++seq).toString(16).padStart(6, '0')}`;
    await pool.query(`UPDATE workers SET id = $2 WHERE id = $1`, [p.id, novo]);
    workers[workers.indexOf(p.id)] = novo;
    p.id = novo;
  }

  async function candidaturaSemEncuadre(workerId: string, vagaId: string): Promise<void> {
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`, [workerId, vagaId]);
  }

  async function encuadre(workerId: string, vagaId: string): Promise<void> {
    await pool.query(`INSERT INTO encuadres (worker_id, job_posting_id, resultado) VALUES ($1, $2, 'PENDIENTE')`, [workerId, vagaId]);
  }

  async function limpar(): Promise<void> {
    await pool.query(`DELETE FROM worker_message_audit WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM worker_reminder_state WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM messaging_variable_tokens WHERE worker_id = ANY($1)`, [workers]).catch(() => undefined);
    await pool.query(`DELETE FROM talentum_prescreenings WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM domain_events WHERE event LIKE 'crl4nf.%' OR payload->>'tag' = $1`, [TAG]);
    await pool.query(`DELETE FROM notification_events WHERE payload->>'tag' = $1`, [TAG]);
    await pool.query(`DELETE FROM message_template_drafts WHERE slug LIKE $1`, [`%${TAG}%`]);
    for (const slug of templatesSemeados) await pool.query(`DELETE FROM message_templates WHERE slug = $1`, [slug]);
  }

  beforeAll(async () => {
    pool = novoPool();
    stub = await startPeriskopeEnvioStub();
    sockets = espiarSockets();
    admin = await staffAuth(`${TAG}-admin`, 'admin');
    recruiter = await staffAuth(`${TAG}-recruiter`, 'recruiter');
    for (const slug of TEMPLATES) {
      const existe = await n(`SELECT count(*)::int AS n FROM message_templates WHERE slug = $1`, [slug]);
      if (existe === 0) {
        await seedTemplate(pool, slug);
        templatesSemeados.push(slug);
      }
    }
    // Rede de segurança do sweep-safe: ele processa `vacancy.created` (convite por WhatsApp) e `worker.mirror_requested` (Ana Care) PENDENTES de
    // qualquer origem; se a base já tiver um, o teste recusa rodar em vez de disparar efeito para fora.
    const perigosos = await n(
      `SELECT count(*)::int AS n FROM domain_events WHERE status = 'pending' AND event IN ('vacancy.created', 'worker.mirror_requested') AND created_at < NOW() - INTERVAL '5 minutes'`,
      [],
    );
    if (perigosos > 0) throw new Error(`base com ${perigosos} evento(s) pendente(s) de vacancy.created/worker.mirror_requested: o sweep-safe os processaria`);
  });

  afterAll(async () => {
    sockets.restaurar();
    await limpar();
    await stub.close();
    await pool.end();
  });
  beforeEach(() => stub.limpar());

  // ── POST /api/admin/messaging/whatsapp/vacancy-match ──────────────────────────────────────────────────────────────

  describe('POST /api/admin/messaging/whatsapp/vacancy-match', () => {
    const url = '/api/admin/messaging/whatsapp/vacancy-match';
    const h = () => ({ headers: admin.headers });

    it('200 para prestador REGISTERED no canal periskope: 1 envio no stub, log individual `ar_vacancy_match_complete`, `messaged_at` na candidatura e auditoria de decisão `sent`', async () => {
      const [w, v] = [await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' }), await semearVaga()];
      await candidaturaSemEncuadre(w.id, v);

      const res = await api.post(url, { workerId: w.id, jobPostingId: v }, h());

      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(expect.arrayContaining(['success']));
      expect(res.data.success).toBe(true);
      expect(enviosPara(w.phone)).toHaveLength(1);
      const log = (await pool.query(`SELECT template_slug, status, source, phone, triggered_by, twilio_sid, job_posting_id FROM whatsapp_bulk_dispatch_logs WHERE worker_id = $1`, [w.id])).rows;
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ template_slug: 'ar_vacancy_match_complete', status: 'sent', source: 'individual', phone: null, job_posting_id: v });
      expect(log[0].triggered_by).toMatch(/^admin:/);
      expect(log[0].twilio_sid).toMatch(/^stub-/);
      expect(await n(`SELECT count(*)::int AS n FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2 AND messaged_at IS NOT NULL`, [w.id, v])).toBe(1);
      const audit = (await pool.query(`SELECT template_slug, channel, source, outcome, worker_status_at_dispatch FROM worker_message_audit WHERE worker_id = $1`, [w.id])).rows;
      expect(audit).toEqual([{ template_slug: 'ar_vacancy_match_complete', channel: 'periskope', source: 'individual', outcome: 'sent', worker_status_at_dispatch: 'REGISTERED' }]);
    });

    it('o template segue o status: INCOMPLETE_REGISTER usa `ar_vacancy_match_incomplete`', async () => {
      const [w, v] = [await semearPrestadorN({ canal: 'periskope', status: 'INCOMPLETE_REGISTER' }), await semearVaga()];
      const res = await api.post(url, { workerId: w.id, jobPostingId: v }, h());

      expect(res.status).toBe(200);
      expect((await pool.query(`SELECT template_slug FROM whatsapp_bulk_dispatch_logs WHERE worker_id = $1`, [w.id])).rows).toEqual([{ template_slug: 'ar_vacancy_match_incomplete' }]);
      expect(enviosPara(w.phone)).toHaveLength(1);
    });

    it('LISTA: 502 `{ error }` para canal twilio sem credencial — nada é enviado nem gravado (sem log, sem messaged_at, sem auditoria)', async () => {
      const [w, v] = [await semearPrestadorN({ canal: 'twilio', status: 'REGISTERED' }), await semearVaga()];
      await candidaturaSemEncuadre(w.id, v);

      const res = await api.post(url, { workerId: w.id, jobPostingId: v }, h());

      expect(res.status).toBe(502);
      expect(typeof res.data.error).toBe('string');
      expect(stub.calls).toHaveLength(0);
      expect(await n(`SELECT count(*)::int AS n FROM whatsapp_bulk_dispatch_logs WHERE worker_id = $1`, [w.id])).toBe(0);
      expect(await n(`SELECT count(*)::int AS n FROM worker_message_audit WHERE worker_id = $1`, [w.id])).toBe(0);
      expect(await n(`SELECT count(*)::int AS n FROM worker_job_applications WHERE worker_id = $1 AND messaged_at IS NOT NULL`, [w.id])).toBe(0);
    });

    it('400 `{ error }` sem workerId ou sem jobPostingId; 404 `Worker não encontrado`; 422 WORKER_STATUS_INVALID (DISABLED) e WORKER_NO_PHONE — o stub não recebe nada', async () => {
      const [ok, v] = [await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' }), await semearVaga()];
      const semWorker = await api.post(url, { jobPostingId: v }, h());
      expect(semWorker.status).toBe(400);
      expect(semWorker.data).toEqual({ error: 'workerId e jobPostingId são obrigatórios' });
      const semVaga = await api.post(url, { workerId: ok.id }, h());
      expect(semVaga.status).toBe(400);
      expect(semVaga.data).toEqual({ error: 'workerId e jobPostingId são obrigatórios' });

      const inexistente = await api.post(url, { workerId: UUID_INEXISTENTE, jobPostingId: v }, h());
      expect(inexistente.status).toBe(404);
      expect(inexistente.data).toEqual({ error: 'Worker não encontrado' });

      const desativado = await semearPrestadorN({ canal: 'periskope', status: 'DISABLED' });
      const invalido = await api.post(url, { workerId: desativado.id, jobPostingId: v }, h());
      expect(invalido.status).toBe(422);
      expect(invalido.data.error).toBe('WORKER_STATUS_INVALID');
      expect(typeof invalido.data.detail).toBe('string');

      const semFone = await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED', phone: null });
      const noPhone = await api.post(url, { workerId: semFone.id, jobPostingId: v }, h());
      expect(noPhone.status).toBe(422);
      expect(noPhone.data.error).toBe('WORKER_NO_PHONE');
      expect(stub.calls).toHaveLength(0);
    });

    it('422 pelo guard anti-spam no segundo convite da mesma vaga ao mesmo prestador (a trava anti-duplicidade vem ANTES do envio); `resend: true` é o caminho do botão "Reenviar"', async () => {
      const [w, v] = [await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' }), await semearVaga()];
      expect((await api.post(url, { workerId: w.id, jobPostingId: v }, h())).status).toBe(200);
      stub.limpar();

      const segundo = await api.post(url, { workerId: w.id, jobPostingId: v }, h());

      expect(segundo.status).toBe(422);
      expect(typeof segundo.data.error).toBe('string');
      expect(typeof segundo.data.detail).toBe('string');
      expect(stub.calls).toHaveLength(0);
      expect(await n(`SELECT count(*)::int AS n FROM whatsapp_bulk_dispatch_logs WHERE worker_id = $1`, [w.id])).toBe(1);
    });

    it('401 sem token; 403 com token de prestador (role worker) — nada é enviado', async () => {
      const [w, v] = [await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' }), await semearVaga()];
      expect((await api.post(url, { workerId: w.id, jobPostingId: v })).status).toBe(401);
      expect((await api.post(url, { workerId: w.id, jobPostingId: v }, headersPrestador(`${TAG}-w`))).status).toBe(403);
      expect(stub.calls).toHaveLength(0);
    });

    it('0 conexão para host externo de mensageria até o fim desta rota (espiarSockets)', () => {
      provaSemHostExterno('vacancy-match');
    });
  });

  // ── POST /api/admin/notifications/:id/read ────────────────────────────────────────────────────────────────────────

  describe('POST /api/admin/notifications/:id/read', () => {
    const url = (id: string) => `/api/admin/notifications/${id}/read`;
    const h = (a = admin) => ({ headers: a.headers });

    async function semearNotificacao(uid: string): Promise<string> {
      const tipo = (await pool.query<{ code: string }>(`SELECT code FROM notification_types ORDER BY code LIMIT 1`)).rows[0].code;
      const ev = (
        await pool.query<{ id: string }>(`INSERT INTO notification_events (type_code, actor_uid, payload) VALUES ($1, $2, $3::jsonb) RETURNING id`, [tipo, `${TAG}-ator`, JSON.stringify({ tag: TAG })])
      ).rows[0].id;
      return (await pool.query<{ id: string }>(`INSERT INTO notifications (event_id, recipient_uid) VALUES ($1, $2) RETURNING id`, [ev, uid])).rows[0].id;
    }
    const lida = async (id: string): Promise<Date | null> => (await pool.query(`SELECT read_at FROM notifications WHERE id = $1`, [id])).rows[0].read_at;

    it('200 `{ success: true }` grava `read_at`; marcar de novo é 200 e NÃO move o `read_at` (LISTA: idempotente, sem aviso)', async () => {
      const id = await semearNotificacao(`${TAG}-admin`);
      expect(await lida(id)).toBeNull();

      const res = await api.post(url(id), {}, h());
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true });
      const primeira = await lida(id);
      expect(primeira).not.toBeNull();

      const de_novo = await api.post(url(id), {}, h());
      expect(de_novo.status).toBe(200);
      expect(de_novo.data).toEqual({ success: true });
      expect(await lida(id)).toEqual(primeira);
    });

    it('404 NOTIFICATION_NOT_FOUND para notificação de OUTRO destinatário e para id inexistente (a mesma resposta); a do outro continua não lida', async () => {
      const alheia = await semearNotificacao(`${TAG}-recruiter`);

      const outro = await api.post(url(alheia), {}, h());
      expect(outro.status).toBe(404);
      expect(outro.data).toMatchObject({ success: false, code: 'NOTIFICATION_NOT_FOUND' });
      expect(Object.keys(outro.data).sort()).toEqual(['code', 'error', 'success']);

      const inexistente = await api.post(url(UUID_INEXISTENTE), {}, h());
      expect(inexistente.status).toBe(404);
      expect(inexistente.data.code).toBe('NOTIFICATION_NOT_FOUND');
      expect(await lida(alheia)).toBeNull();
    });

    it('400 `{ success:false, error:"Invalid params" }` para id que não é UUID; 401 sem token — nada é gravado', async () => {
      const id = await semearNotificacao(`${TAG}-admin`);
      const ruim = await api.post(url('nao-e-uuid'), {}, h());
      expect(ruim.status).toBe(400);
      expect(ruim.data).toEqual({ success: false, error: 'Invalid params' });
      expect((await api.post(url(id), {})).status).toBe(401);
      expect(await lida(id)).toBeNull();
    });

    it('LISTA: recruiter também marca a PRÓPRIA notificação (200) — com o engine ABAC desligado qualquer staff passa; a posse é o único filtro', async () => {
      const id = await semearNotificacao(`${TAG}-recruiter`);
      const res = await api.post(url(id), {}, h(recruiter));
      expect(res.status).toBe(200);
      expect(await lida(id)).not.toBeNull();
    });
  });

  // ── POST /api/admin/template-drafts/:id/submit ────────────────────────────────────────────────────────────────────

  describe('POST /api/admin/template-drafts/:id/submit', () => {
    const url = (id: string) => `/api/admin/template-drafts/${id}/submit`;
    const h = (a = admin) => ({ headers: a.headers });

    async function semearRascunho(): Promise<string> {
      const criado = await api.post(
        '/api/admin/template-drafts',
        { slug: `${TAG}_${++seq}`, name: 'Crl4 submit', body: 'Hola {{worker_name}}, te esperamos para el caso {{case_number}}, gracias.', category: 'UTILITY', language: 'es-AR' },
        h(),
      );
      if (criado.status !== 201 && criado.status !== 200) throw new Error(`rascunho não criado: ${criado.status} ${JSON.stringify(criado.data).slice(0, 200)}`);
      return criado.data.data.draft.id as string;
    }
    const estado = async (id: string) => (await pool.query(`SELECT content_sid, submitted_at FROM message_template_drafts WHERE id = $1`, [id])).rows[0];

    it('400 `confirmacao_obrigatoria` sem `confirmado: true` (a rota irreversível exige o aceite explícito); nada é submetido', async () => {
      const id = await semearRascunho();
      for (const corpo of [{}, { confirmado: false }, { confirmado: 'true' }]) {
        const res = await api.post(url(id), corpo, h());
        expect({ status: res.status, data: res.data }).toEqual({ status: 400, data: { success: false, error: 'confirmacao_obrigatoria' } });
      }
      expect(await estado(id)).toEqual({ content_sid: null, submitted_at: null });
    });

    it('503 `submissao_indisponivel` com `motivo` quando a submissão está desligada (estado de fábrica da stack de teste): nada sai para a Twilio e o rascunho não muda', async () => {
      const id = await semearRascunho();
      const res = await api.post(url(id), { confirmado: true }, h());

      expect(res.status).toBe(503);
      expect(res.data.success).toBe(false);
      expect(res.data.error).toBe('submissao_indisponivel');
      expect(typeof res.data.motivo).toBe('string');
      expect(Object.keys(res.data).sort()).toEqual(['error', 'motivo', 'success']);
      expect(await estado(id)).toEqual({ content_sid: null, submitted_at: null });
      expect(stub.calls).toHaveLength(0);
    });

    it('404 `draft_nao_encontrado` para rascunho inexistente (o 404 vem ANTES do 503 "desligado": quem existe recebe 503, quem não existe, 404)', async () => {
      const res = await api.post(url(UUID_INEXISTENTE), { confirmado: true }, h());
      expect(res.status).toBe(404);
      expect(res.data).toEqual({ success: false, error: 'draft_nao_encontrado' });
    });

    it('401 sem token; 403 para recruiter (a rota é admin-only mesmo com o engine desligado)', async () => {
      const id = await semearRascunho();
      expect((await api.post(url(id), { confirmado: true })).status).toBe(401);
      expect((await api.post(url(id), { confirmado: true }, h(recruiter))).status).toBe(403);
      expect(await estado(id)).toEqual({ content_sid: null, submitted_at: null });
    });
  });

  // ── POST /api/internal/bulk-dispatch/process ──────────────────────────────────────────────────────────────────────

  describe('POST /api/internal/bulk-dispatch/process', () => {
    const url = '/api/internal/bulk-dispatch/process';
    const detalheDe = (data: { details: Array<{ workerId: string }> }, id: string) => data.details.find((d) => d.workerId === id);

    it('403 `{ error: "Forbidden" }` sem o segredo interno — o stub não recebe nada', async () => {
      const res = await api.post(url, {});
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
      expect(stub.calls).toHaveLength(0);
    });

    it('200 envia ao elegível, com tudo gravado: stub recebe 1 envio; log `bulk` (phone NULL), reminder_state `sent`, auditoria `sent`; o de teste (`is_test`) e o já avisado hoje ficam de fora; LISTA: dry-run entrega o telefone em claro e diz `sent` sem enviar', async () => {
      const v = await semearVaga();
      const elegivel = await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' });
      const falha = await semearPrestadorN({ canal: 'twilio', status: 'REGISTERED' });
      const deTeste = await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED', isTest: true });
      await idPrimeiro(elegivel);
      await idPrimeiro(falha);
      for (const w of [elegivel, falha, deTeste]) await encuadre(w.id, v);

      // dry-run: lista quem receberia, grava nada, envia nada
      const seco = await api.post(url, { dryRun: true }, { headers: headersInternos });
      expect(seco.status).toBe(200);
      expect(seco.data).toMatchObject({ success: true, dryRun: true, sent: 0, errors: 0 });
      expect(seco.data.batchId).toMatch(UUID_RE);
      expect(detalheDe(seco.data, elegivel.id)).toEqual({ workerId: elegivel.id, phone: elegivel.phone, status: 'sent' });
      expect(detalheDe(seco.data, deTeste.id)).toBeUndefined();
      expect(stub.calls).toHaveLength(0);
      expect(await n(`SELECT count(*)::int AS n FROM worker_reminder_state WHERE worker_id = ANY($1)`, [[elegivel.id, falha.id]])).toBe(0);

      // envio ao stub do Periskope (limit 2: só os 2 primeiros por id, os do teste — a base de CI pode ter outros elegíveis)
      const res = await api.post(url, { limit: 2 }, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['batchId', 'details', 'dryRun', 'errors', 'sent', 'success', 'total']);
      expect(res.data).toMatchObject({ success: true, dryRun: false });
      expect(res.data.total).toBe(2);
      expect(res.data.details).toHaveLength(2);
      const ok = detalheDe(res.data, elegivel.id) as Record<string, unknown>;
      expect(ok).toMatchObject({ workerId: elegivel.id, phone: elegivel.phone, status: 'sent' });
      expect(String(ok.twilioSid)).toMatch(/^stub-/);
      const ruim = detalheDe(res.data, falha.id) as Record<string, unknown>;
      expect(ruim).toMatchObject({ workerId: falha.id, status: 'error' });
      expect(typeof ruim.error).toBe('string');
      expect(detalheDe(res.data, deTeste.id)).toBeUndefined();
      expect(enviosPara(elegivel.phone)).toHaveLength(1);
      expect(enviosPara(falha.phone)).toHaveLength(0);
      expect(enviosPara(deTeste.phone)).toHaveLength(0);

      const log = (await pool.query(`SELECT worker_id, status, source, phone, triggered_by, template_slug, batch_id FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1) ORDER BY status`, [[elegivel.id, falha.id, deTeste.id]])).rows;
      expect(log).toEqual([
        { worker_id: falha.id, status: 'error', source: 'bulk', phone: null, triggered_by: 'scheduler', template_slug: 'complete_register_ofc', batch_id: res.data.batchId },
        { worker_id: elegivel.id, status: 'sent', source: 'bulk', phone: null, triggered_by: 'scheduler', template_slug: 'complete_register_ofc', batch_id: res.data.batchId },
      ]);
      const estados = (await pool.query(`SELECT worker_id, status FROM worker_reminder_state WHERE worker_id = ANY($1) ORDER BY status`, [[elegivel.id, falha.id, deTeste.id]])).rows;
      expect(estados).toEqual([{ worker_id: falha.id, status: 'failed' }, { worker_id: elegivel.id, status: 'sent' }]);
      const audit = (await pool.query(`SELECT worker_id, channel, source, outcome, actor_uid FROM worker_message_audit WHERE worker_id = ANY($1) ORDER BY outcome`, [[elegivel.id, falha.id]])).rows;
      expect(audit).toEqual([
        { worker_id: falha.id, channel: 'twilio', source: 'bulk', outcome: 'failed', actor_uid: 'scheduler' },
        { worker_id: elegivel.id, channel: 'periskope', source: 'bulk', outcome: 'sent', actor_uid: 'scheduler' },
      ]);

      // dedup do dia: a segunda chamada não reenvia a ninguém destes
      stub.limpar();
      const outra = await api.post(url, { dryRun: true }, { headers: headersInternos });
      expect(outra.status).toBe(200);
      expect(detalheDe(outra.data, elegivel.id)).toBeUndefined();
      expect(detalheDe(outra.data, falha.id)).toBeUndefined();
      expect(enviosPara(elegivel.phone)).toHaveLength(0);
    });

    it('`limit` corta a lista nos N primeiros elegíveis (por id) antes de enviar', async () => {
      const v = await semearVaga();
      const [a, b] = [await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' }), await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' })];
      await encuadre(a.id, v);
      await encuadre(b.id, v);

      const res = await api.post(url, { dryRun: true, limit: 1 }, { headers: headersInternos });

      expect(res.status).toBe(200);
      expect(res.data.total).toBe(1);
      expect(res.data.details).toHaveLength(1);
    });

    it('0 conexão para host externo de mensageria até o fim desta rota (espiarSockets)', () => {
      provaSemHostExterno('bulk-dispatch/process');
    });
  });

  // ── POST /api/internal/bulk-dispatch/talentum-incomplete ──────────────────────────────────────────────────────────

  describe('POST /api/internal/bulk-dispatch/talentum-incomplete', () => {
    const url = '/api/internal/bulk-dispatch/talentum-incomplete';

    async function candidatura(workerId: string, vagaId: string, estagio: string, diasParada: number): Promise<void> {
      await pool.query(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source, updated_at) VALUES ($1, $2, $3, 'talentum', NOW() - make_interval(days => $4::int))`,
        [workerId, vagaId, estagio, diasParada],
      );
      // spec 120 CA-10: o T9 só avisa card de ORIGEM Talentum (talentum_prescreenings) e sem recibo do serviço novo (prescreening_event_receipt)
      await pool.query(
        `INSERT INTO talentum_prescreenings (talentum_prescreening_id, talentum_profile_id, worker_id, job_posting_id, job_case_name, status, environment)
         VALUES ($1, $2, $3, $4, 'caso', 'IN_PROGRESS', 'test')`,
        [`${TAG}-tp-${workerId}`, `${TAG}-prof-${workerId}`, workerId, vagaId],
      );
    }

    it('403 `{ error: "Forbidden" }` sem o segredo interno', async () => {
      const res = await api.post(url, {});
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
    });

    it('200 `{ success, batchId, total, sent, errors }`: avisa quem está em PRE_SCREENING/IN_PROGRESS há mais de 1 dia; LISTA: `{ dryRun: true }` é ignorado e o envio acontece (ao stub); recente e de teste ficam de fora', async () => {
      const v = await semearVaga();
      const parado = await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' });
      const emAndamento = await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' });
      const recente = await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' });
      const deTeste = await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED', isTest: true });
      await candidatura(parado.id, v, 'PRE_SCREENING', 10);
      await candidatura(emAndamento.id, v, 'IN_PROGRESS', 2);
      await candidatura(recente.id, v, 'PRE_SCREENING', 0);
      await candidatura(deTeste.id, v, 'PRE_SCREENING', 10);

      const res = await api.post(url, { dryRun: true }, { headers: headersInternos });

      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['batchId', 'errors', 'sent', 'success', 'total']);
      expect(res.data.success).toBe(true);
      expect(res.data.batchId).toMatch(UUID_RE);
      expect(res.data.sent).toBeGreaterThanOrEqual(2);
      expect(enviosPara(parado.phone)).toHaveLength(1); // LISTA: o dryRun foi ignorado
      expect(enviosPara(emAndamento.phone)).toHaveLength(1);
      expect(enviosPara(recente.phone)).toHaveLength(0);
      expect(enviosPara(deTeste.phone)).toHaveLength(0);

      const log = (await pool.query(`SELECT worker_id, status, source, phone, triggered_by, template_slug, batch_id FROM whatsapp_bulk_dispatch_logs WHERE worker_id = ANY($1) ORDER BY worker_id`, [[parado.id, emAndamento.id, recente.id, deTeste.id]])).rows;
      expect(log.map((l) => l.worker_id).sort()).toEqual([parado.id, emAndamento.id].sort());
      expect(log.every((l) => l.status === 'sent' && l.source === 'bulk' && l.phone === null && l.triggered_by === 'scheduler' && l.template_slug === 'talentum_incomplete_reminder' && l.batch_id === res.data.batchId)).toBe(true);
      expect(await n(`SELECT count(*)::int AS n FROM worker_reminder_state WHERE worker_id = ANY($1) AND template_slug = 'talentum_incomplete_reminder' AND status = 'sent' AND sent_date = CURRENT_DATE`, [[parado.id, emAndamento.id]])).toBe(2);
      expect(await n(`SELECT count(*)::int AS n FROM worker_message_audit WHERE worker_id = ANY($1) AND outcome = 'sent' AND source = 'bulk' AND channel = 'periskope'`, [[parado.id, emAndamento.id]])).toBe(2);

      // dedup do dia
      stub.limpar();
      const outra = await api.post(url, {}, { headers: headersInternos });
      expect(outra.status).toBe(200);
      expect(enviosPara(parado.phone)).toHaveLength(0);
      expect(enviosPara(emAndamento.phone)).toHaveLength(0);
    });

    it('0 conexão para host externo de mensageria até o fim desta rota (espiarSockets)', () => {
      provaSemHostExterno('talentum-incomplete');
    });
  });

  // ── POST /api/internal/events/sweep-safe ──────────────────────────────────────────────────────────────────────────

  describe('POST /api/internal/events/sweep-safe', () => {
    const url = '/api/internal/events/sweep-safe';
    const ALLOWLIST = ['vacancy.created', 'worker.mirror_requested', 'worker.registration_completed'];

    async function evento(event: string, ago: string, payload: object = {}): Promise<string> {
      return (
        await pool.query<{ id: string }>(
          `INSERT INTO domain_events (event, payload, status, created_at) VALUES ($1, $2::jsonb, 'pending', NOW() - $3::interval) RETURNING id`,
          [event, JSON.stringify({ tag: TAG, ...payload }), ago],
        )
      ).rows[0].id;
    }
    const statusDe = async (id: string): Promise<string | null> => (await pool.query(`SELECT status FROM domain_events WHERE id = $1`, [id])).rows[0]?.status ?? null;

    it('403 `{ error: "Forbidden" }` sem o segredo interno', async () => {
      const res = await api.post(url, {});
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
    });

    it('200 `{ deleted, processed, total, byEvent }` com UMA chave por evento do allowlist, em qualquer base', async () => {
      const res = await api.post(url, {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['byEvent', 'deleted', 'processed', 'total']);
      expect(Object.keys(res.data.byEvent).sort()).toEqual(ALLOWLIST);
      for (const k of ALLOWLIST) expect(Object.keys(res.data.byEvent[k]).sort()).toEqual(['processed', 'total']);
      expect(res.data.processed).toBe(ALLOWLIST.reduce((s, k) => s + res.data.byEvent[k].processed, 0));
      expect(res.data.total).toBe(ALLOWLIST.reduce((s, k) => s + res.data.byEvent[k].total, 0));
    });

    it('só toca o allowlist e só o que tem mais de 5 min: velho do allowlist é processado; recente e evento fora do allowlist continuam `pending`; o mirror redundante (worker já espelhado) é APAGADO sem chamar a Ana Care', async () => {
      const velho = await evento('worker.registration_completed', '10 minutes', { workerId: UUID_INEXISTENTE });
      const recente = await evento('worker.registration_completed', '1 minute', { workerId: UUID_INEXISTENTE });
      const fora = await evento('crl4nf.fora_do_allowlist', '10 minutes');
      const espelhado = await semearPrestadorN({ canal: 'periskope', status: 'REGISTERED' });
      await pool.query(`UPDATE workers SET ana_care_synced_at = NOW() WHERE id = $1`, [espelhado.id]);
      const redundante = await evento('worker.mirror_requested', '40 minutes', { workerId: espelhado.id });
      const outbox = await n(`SELECT count(*)::int AS n FROM messaging_outbox`, []);

      const res = await api.post(url, {}, { headers: headersInternos });

      expect(res.status).toBe(200);
      expect(res.data.deleted).toBeGreaterThanOrEqual(1);
      expect(res.data.byEvent['worker.registration_completed'].total).toBeGreaterThanOrEqual(1);
      expect(await statusDe(velho)).not.toBe('pending');
      expect(await statusDe(recente)).toBe('pending');
      expect(await statusDe(fora)).toBe('pending');
      expect(await statusDe(redundante)).toBeNull(); // apagado
      expect(await n(`SELECT count(*)::int AS n FROM messaging_outbox`, [])).toBe(outbox);
      expect(stub.calls).toHaveLength(0);
    });

    it('LISTA: `limit` vale POR EVENTO — com 2 `registration_completed` velhos e `limit=1`, só 1 é varrido', async () => {
      const [a, b] = [await evento('worker.registration_completed', '20 minutes', { workerId: UUID_INEXISTENTE }), await evento('worker.registration_completed', '19 minutes', { workerId: UUID_INEXISTENTE })];

      const res = await api.post(`${url}?limit=1`, {}, { headers: headersInternos });

      expect(res.status).toBe(200);
      expect(res.data.byEvent['worker.registration_completed'].total).toBe(1);
      const status = [await statusDe(a), await statusDe(b)];
      expect(status.filter((s) => s === 'pending')).toHaveLength(1);
    });

    it('400 `{ error }` com a mensagem do zod para olderThanMinutes/limit fora da faixa ou não numéricos — nada é varrido', async () => {
      const pendente = await evento('worker.registration_completed', '30 minutes', { workerId: UUID_INEXISTENTE });
      for (const q of ['olderThanMinutes=0', 'olderThanMinutes=1441', 'limit=0', 'limit=1001', 'limit=abc']) {
        const res = await api.post(`${url}?${q}`, {}, { headers: headersInternos });
        expect({ q, status: res.status, chaves: Object.keys(res.data) }).toEqual({ q, status: 400, chaves: ['error'] });
        expect(typeof res.data.error).toBe('string');
      }
      expect(await statusDe(pendente)).toBe('pending');
    });

    it('0 conexão para host externo de mensageria até o fim desta rota (espiarSockets)', () => {
      provaSemHostExterno('sweep-safe');
    });
  });

  describe('prova de 0 canal externo (total)', () => {
    it('o processo do teste não abriu conexão fora de loopback (o stub do Periskope foi o único destino de envio; o espião enxerga o loopback — controle do controle)', async () => {
      await sockets.controleDoControle(Number(process.env.PERISKOPE_STUB_PORT ?? 9911));
      expect(sockets.destinos.length).toBeGreaterThan(0);
      expect(sockets.foraDeLoopback()).toEqual([]);
    });
  });
});
