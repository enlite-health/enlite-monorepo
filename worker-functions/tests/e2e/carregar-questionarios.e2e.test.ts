/**
 * T516 (spec 120 §9.2): script de carga em massa, contra POSTGRES REAL + stub HTTP do prescreening-service (porta efêmera;
 * nada sai para serviço/canal de verdade). Fixtures inventadas.
 * (a) sem flag = DRY-RUN: 0 chamadas ao serviço, 0 recibo, conta as candidatas (rascunho, apagada e com recibo ficam de fora);
 * (b) --apply: carrega 1 vaga por vez (concorrência 1), grava recibo, saída só ids e contagens;
 * (c) falha do serviço numa vaga não impede as outras; exit 1; só o NOME do erro na saída.
 * Sabotagem: trocar o default de dry-run em scripts/carregar-questionarios.ts → (a) fica VERMELHO.
 */
import http from 'http';
import type { AddressInfo } from 'net';
import { Pool } from 'pg';
import { runCarregarQuestionarios } from '../../scripts/carregar-questionarios';
import { LoadJobPostingQuestionnaireUseCase } from '../../src/modules/matching/application/prescreening/LoadJobPostingQuestionnaireUseCase';
import { PgQuestionnaireLoadUnitOfWork } from '../../src/modules/matching/infrastructure/PgQuestionnaireLoadUnitOfWork';
import { HttpPrescreeningQuestionnaireClient } from '../../src/modules/matching/infrastructure/HttpPrescreeningQuestionnaireClient';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const PREFIX = 'T516-';
const PERGUNTA = 'pergunta sintetica';

describe('T516 — scripts/carregar-questionarios (Postgres real)', () => {
  let admin: Pool;
  let server: http.Server;
  let baseUrl: string;
  let puts: string[] = [];
  let emVoo = 0;
  let maxEmVoo = 0;
  let falharEm: string | null = null;

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const id = /job-postings\/([0-9a-f-]{36})\//.exec(req.url ?? '')![1];
        puts.push(id);
        emVoo += 1; maxEmVoo = Math.max(maxEmVoo, emVoo);
        await new Promise((r) => setTimeout(r, 30));
        emVoo -= 1;
        if (id === falharEm) { res.writeHead(500).end(PERGUNTA); return; }
        const questions = JSON.parse(Buffer.concat(chunks).toString()).questions;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jobPostingId: id, version: 1, publishedAt: new Date().toISOString(), questions }));
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await admin.query(`DELETE FROM job_postings WHERE title LIKE $1`, [`${PREFIX}%`]);
    await admin.end();
    await new Promise((done) => server.close(done));
  });
  beforeEach(() => { puts = []; emVoo = 0; maxEmVoo = 0; falharEm = null; });

  async function vaga(extra: { draft?: boolean; apagada?: boolean } = {}): Promise<string> {
    const id = (await admin.query<{ id: string }>(
      `INSERT INTO job_postings (title, country, is_draft, deleted_at) VALUES ($1, 'AR', $2, $3) RETURNING id`,
      [`${PREFIX}${Date.now()}-${Math.random()}`, !!extra.draft, extra.apagada ? new Date() : null])).rows[0].id;
    await admin.query(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, desired_response, weight)
       VALUES ($1, 1, $2, 'resposta sintetica', 5)`, [id, PERGUNTA]);
    return id;
  }
  const temRecibo = async (id: string) =>
    (await admin.query(`SELECT 1 FROM prescreening_questionnaire_load WHERE job_posting_id = $1`, [id])).rowCount === 1;

  /** `db` só enxerga as vagas deste teste (o banco é compartilhado); o use case é o real, com o stub HTTP. */
  function deps(mine: string[]) {
    const lines: string[] = [];
    let usouUseCase = false;
    const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
    return {
      lines, pool, usou: () => usouUseCase,
      d: {
        db: { query: async (sql: string) => { const r = await admin.query(sql); return { ...r, rows: r.rows.filter((x) => mine.includes(x.id)) }; } } as any,
        useCase: () => {
          usouUseCase = true;
          return new LoadJobPostingQuestionnaireUseCase(new PgQuestionnaireLoadUnitOfWork(pool), new HttpPrescreeningQuestionnaireClient({ baseUrl, authNone: true }));
        },
        log: (l: string) => lines.push(l),
      },
    };
  }

  it('(a) sem flag = dry-run: conta 2 candidatas, 0 PUT, 0 recibo, nem monta o cliente do serviço', async () => {
    const [a, b] = [await vaga(), await vaga()];
    const [rascunho, apagada, comRecibo] = [await vaga({ draft: true }), await vaga({ apagada: true }), await vaga()];
    await admin.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [comRecibo]);
    const { lines, usou, pool, d } = deps([a, b, rascunho, apagada, comRecibo]);
    expect(await runCarregarQuestionarios([], d)).toBe(0);
    expect(lines.pop()).toBe('DRY-RUN candidatas=2 ok=0 falha=0');
    expect(lines.sort()).toEqual([`candidata ${a}`, `candidata ${b}`].sort());
    expect(puts).toEqual([]);
    expect(usou()).toBe(false);
    expect(await temRecibo(a)).toBe(false);
    await pool.end();
  });

  it('(b) --apply: 3 vagas, concorrência 1, recibo gravado, saída só ids e contagens', async () => {
    const ids = [await vaga(), await vaga(), await vaga()];
    const { lines, pool, d } = deps(ids);
    expect(await runCarregarQuestionarios(['--apply'], d)).toBe(0);
    expect(lines.pop()).toBe('APPLY candidatas=3 ok=3 falha=0');
    expect([...lines].sort()).toEqual(ids.map((i) => `ok ${i}`).sort());
    expect(puts.sort()).toEqual([...ids].sort());
    expect(maxEmVoo).toBe(1);
    for (const id of ids) expect(await temRecibo(id)).toBe(true);
    expect(lines.join('\n')).not.toContain(PERGUNTA);
    await pool.end();
  });

  it('(c) falha numa vaga: as outras carregam, exit 1, só o nome do erro, 0 recibo da que falhou', async () => {
    const [ok, ruim] = [await vaga(), await vaga()];
    falharEm = ruim;
    const { lines, pool, d } = deps([ok, ruim]);
    expect(await runCarregarQuestionarios(['--apply'], d)).toBe(1);
    expect(lines.pop()).toBe('APPLY candidatas=2 ok=1 falha=1');
    expect(lines.find((l) => l.startsWith('falha'))).toBe(`falha ${ruim} PrescreeningServiceUnavailableError`);
    expect(lines.join('\n')).not.toContain(PERGUNTA);
    expect(await temRecibo(ok)).toBe(true);
    expect(await temRecibo(ruim)).toBe(false);
    await pool.end();
  });
});
