/**
 * Caracterização L1 (patient-service) — grupo RECONCILIAÇÃO DE PACIENTES (14 rotas, T280 nº 116-129; card #72, T283).
 *
 * O que o monólito faz HOJE com `/api/admin/patient-reconciliation/*`: NADA. O router (`patientReconciliationRoutes.ts`) e o
 * controller (`createPatientReconciliationController`) existem e têm teste unitário, mas nenhum `app.use(...)` do `index.ts` /
 * `bootstrap/` os monta (grep `patient-reconciliation|createPatientReconciliation` em `src/` fora do módulo = 0). Então as 14
 * rotas declaradas respondem o 404 padrão do Express — mesmo com token de admin.
 *
 * LISTA: as 14 rotas existem no inventário (T101) e na árvore de código, mas NÃO existem na API. Ou é módulo inacabado (spec 003
 * retomada sem montar), ou código morto. Quem extrair o patient-service NÃO pode assumir que elas funcionam hoje: montá-las seria
 * mudança de comportamento, não extração. O teste grava o 404; se alguém montar o router, este arquivo fica vermelho de propósito.
 *
 * Canal real: `POST /runs/anacare` teria efeito para fora (API de paciente do Ana Care, hoje `AnaCarePatientApiUnavailable`), mas
 * como a rota não é montada o handler nunca roda. Prova: a tabela `patient_source_runs` não ganha linha.
 */
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const BASE = '/api/admin/patient-reconciliation';

const ROTAS: ReadonlyArray<readonly [number, 'get' | 'post' | 'delete', string]> = [
  [116, 'post', '/apply'],
  [117, 'post', '/bulk-rules'],
  [118, 'delete', `/bulk-rules/${UUID_INEXISTENTE}`],
  [119, 'get', '/history'],
  [120, 'get', '/inventory'],
  [121, 'get', '/inventory/both'],
  [122, 'get', '/items'],
  [123, 'post', `/items/${UUID_INEXISTENTE}/decide`],
  [124, 'post', `/links/${UUID_INEXISTENTE}/confirm`],
  [125, 'post', `/links/${UUID_INEXISTENTE}/deny`],
  [126, 'post', '/patients/diff'],
  [127, 'get', '/runs'],
  [128, 'get', `/runs/${UUID_INEXISTENTE}`],
  [129, 'post', '/runs/anacare'],
];

describe('L1 · reconciliação de pacientes — 14 rotas declaradas e NÃO montadas (caracterização)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;

  const contaRuns = async (): Promise<number> =>
    (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM patient_source_runs')).rows[0].n;

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl1-reconc-admin', 'admin');
  });

  afterAll(async () => {
    await pool.end();
  });

  it.each(ROTAS)('T280 #%i — %s %s responde 404 do Express com token de admin (rota não montada)', async (_n, metodo, sufixo) => {
    const antes = await contaRuns();
    const caminho = `${BASE}${sufixo}`;

    const res = await api.request({
      method: metodo,
      url: caminho,
      headers: admin.headers,
      ...(metodo === 'post' ? { data: {} } : {}),
    });

    expect(res.status).toBe(404);
    // Corpo do 404 padrão do Express (HTML com "Cannot <MÉTODO> <caminho>"), não o envelope `{ success, error }` do módulo.
    expect(typeof res.data).toBe('string');
    expect(res.data).toContain(`Cannot ${metodo.toUpperCase()} ${caminho}`);
    // Nenhum handler rodou: nenhuma rodada de snapshot gravada.
    expect(await contaRuns()).toBe(antes);
  });

  it('controle: o mesmo token de admin NÃO recebe 404 numa rota admin que existe (o 404 acima é da rota, não da auth)', async () => {
    const res = await api.get('/api/admin/patient-chat-roles', { headers: admin.headers });
    expect(res.status).toBe(200);
  });
});
