/**
 * PHI PR-A (T214, card #16) — o diagnóstico do paciente NÃO chega ao Vertex nem ao Talentum, provado PELA BORDA.
 *
 * Caminho inteiro, sem dublê de código: paciente com `patients.diagnosis = 'X-SENTINELA-DIAG'` gravado no Postgres da stack →
 * HTTP real nas rotas `generate-talentum-description`, `generate-ai-content` e `publish-talentum` → leitura do que saiu para o
 * "modelo" no log `[VERTEX-STUB] userContents=` do contêiner da API (o preload `vertexInterceptPreload.js`, só da stack de teste,
 * loga o texto do usuário) e do que chegou ao Talentum no `TalentumV2Stub` (porta 9914, no host).
 *
 * CONTROLE POSITIVO (mesma vaga, mesma chamada): `worker_attributes = 'X-SENTINELA-CTRL'` é campo livre PERMITIDO e entra no
 * prompt do usuário — se ele NÃO aparecer no log, o log não captura o texto do usuário e "a sentinela de diagnóstico não
 * apareceu" não prova nada. O `not.toContain(DIAG)` só vale porque o `toContain(CTRL)` passou antes.
 *
 * Massa sintética (prefixo `t214phi`), sem texto clínico real: a "sentinela" é só uma string rastreável.
 */
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { apiContainerLogs, resolveApiContainer } from './helpers/apiContainer';
import { TalentumV2Stub } from '../../src/modules/integration/infrastructure/__tests__/talentumV2Stub';

const DIAG = 'X-SENTINELA-DIAG';
const CTRL = 'X-SENTINELA-CTRL';
const PERGUNTA = 'T214 pergunta de pre-triagem sintetica';
const TAG = `t214phi-${Date.now()}`;
const STUB_PORT = Number(process.env.TALENTUM_STUB_PORT ?? 9914);
const CASO = 870000 + Math.floor(Math.random() * 9000);

describe('PHI PR-A (T214) — diagnóstico do paciente fora do prompt do Vertex e do payload do Talentum (pela borda)', () => {
  const api = clienteApi();
  const stub = new TalentumV2Stub();
  let fecharStub: () => Promise<void>;
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let patientId: string;
  const vagas: string[] = [];

  async function novaVaga(caso: number): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number, worker_attributes)
       VALUES ($1, $2, 'SEARCHING', false, 'AR', true, $3, $4) RETURNING id`,
      [`T214 caso ${caso}`, patientId, caso, CTRL],
    );
    vagas.push(rows[0].id);
    return rows[0].id;
  }

  /** Só as linhas do que foi "enviado ao modelo" (texto do usuário) numa janela do log do contêiner. */
  const textosDoUsuario = (janela: string) => janela.split('\n').filter((l) => l.includes('[VERTEX-STUB] userContents='));

  beforeAll(async () => {
    resolveApiContainer();
    // Falha alto: sem o preload (e sem a linha `userContents=` que ele agora loga) o log não prova nada.
    expect(apiContainerLogs()).toContain('[VERTEX-STUB] preload ativo');
    fecharStub = (await stub.serve(STUB_PORT)).close;
    pool = novoPool();
    admin = await staffAuth('t214phi-admin', 'admin', 'AR');
    patientId = (
      await pool.query<{ id: string }>(
        `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test, diagnosis)
         VALUES ($1, 'T214phi', 'Sintetico', 'AR', true, $2) RETURNING id`,
        [TAG, DIAG],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    try {
      if (pool) {
        await pool.query(`DELETE FROM job_posting_audit_log WHERE job_posting_id = ANY($1::uuid[])`, [vagas]);
        await pool.query(`DELETE FROM job_posting_prescreening_questions WHERE job_posting_id = ANY($1::uuid[])`, [vagas]);
        await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [vagas]);
        if (patientId) await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
        await pool.end();
      }
    } finally {
      if (fecharStub) await fecharStub();
    }
  });

  it('PRÉ-CONDIÇÃO: a sentinela de diagnóstico ESTÁ no Postgres da stack (senão "não vazou" é vácuo)', async () => {
    const { rows } = await pool.query<{ diagnosis: string }>(`SELECT diagnosis FROM patients WHERE id = $1`, [patientId]);
    expect(rows[0].diagnosis).toBe(DIAG);
  });

  it('POST generate-talentum-description: o prompt que sai para o Vertex leva o campo livre (CONTROLE) e NÃO leva o diagnóstico', async () => {
    const vaga = await novaVaga(CASO + 1);
    const antes = apiContainerLogs().length;
    const res = await api.post(`/api/admin/vacancies/${vaga}/generate-talentum-description`, {}, { headers: admin.headers });
    const janela = apiContainerLogs().slice(antes);

    expect(res.status).toBe(200);
    expect(janela).toContain('[VERTEX-STUB] intercepted call');
    const usuario = textosDoUsuario(janela);
    expect(usuario.length).toBeGreaterThanOrEqual(1);
    // CONTROLE POSITIVO: o log captura o texto do usuário (campo livre permitido chega ao modelo)…
    expect(usuario.join('\n')).toContain(CTRL);
    expect(usuario.join('\n')).toContain(String(CASO + 1));
    // …logo a ausência do diagnóstico é prova, não vácuo. Janela INTEIRA (system + usuário + tudo que o contêiner logou).
    expect(janela).not.toContain(DIAG);
  });

  it('POST generate-ai-content (descrição + pré-triagem): 2 chamadas ao modelo, ambas com o CONTROLE e nenhuma com o diagnóstico', async () => {
    const vaga = await novaVaga(CASO + 2);
    const antes = apiContainerLogs().length;
    const res = await api.post(`/api/admin/vacancies/${vaga}/generate-ai-content`, {}, { headers: admin.headers });
    const janela = apiContainerLogs().slice(antes);

    expect(res.status).toBe(200);
    expect(janela.split('\n').filter((l) => l.includes('[VERTEX-STUB] intercepted call'))).toHaveLength(2);
    const usuario = textosDoUsuario(janela);
    expect(usuario).toHaveLength(2);
    expect(usuario.join('\n')).toContain(CTRL); // CONTROLE POSITIVO
    expect(janela).not.toContain(DIAG);
  });

  it('POST publish-talentum (sem descrição pronta → gera pelo Vertex e publica no stub): nada de diagnóstico no modelo nem no Talentum', async () => {
    const vaga = await novaVaga(CASO + 3);
    await pool.query(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, desired_response, weight)
       VALUES ($1, 1, $2, 'sim', 5)`,
      [vaga, PERGUNTA],
    );
    const antes = apiContainerLogs().length;
    const res = await api.post(`/api/admin/vacancies/${vaga}/publish-talentum`, {}, { headers: admin.headers });
    const janela = apiContainerLogs().slice(antes);

    expect(res.status).toBe(200);
    // O Vertex foi usado de verdade neste caminho (a descrição não existia) e o log capturou o texto do usuário.
    expect(janela).toContain('[VERTEX-STUB] intercepted call');
    expect(textosDoUsuario(janela).join('\n')).toContain(CTRL); // CONTROLE POSITIVO (modelo)
    expect(janela).not.toContain(DIAG);

    // O que CHEGOU ao Talentum (stub guarda título/descrição/perguntas do projeto criado).
    expect(stub.count('POST', '/projects')).toBeGreaterThanOrEqual(1);
    const noTalentum = JSON.stringify([...stub.projects.values()]);
    expect(noTalentum).toContain(PERGUNTA); // CONTROLE POSITIVO (Talentum): o stub guarda o que a API enviou
    expect(noTalentum).not.toContain(DIAG);
  });
});
