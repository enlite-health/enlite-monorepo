/**
 * PHI PR-A, T213 — regen-talentum-description-sem-patologia.
 *
 * Cliente REAL (`TalentumApiClient`) contra o stub em memória da Talentum v2 (`talentumV2Stub`) + banco
 * dublê. Nada sai para a rede, nenhum Gemini, nenhum banco real. Massa 100% sintética.
 * Contador do stub = escritas (qualquer método ≠ GET, fora o login) por projeto.
 */
import { TalentumApiClient } from '../../src/modules/integration/infrastructure/TalentumApiClient';
import { TalentumV2Stub } from '../../src/modules/integration/infrastructure/__tests__/talentumV2Stub';
import { parseArgs, regenerarDescricoes, type RegenPorts } from '../regen-talentum-description-sem-patologia';

const originalFetch = global.fetch;
const envBackup = { ...process.env };
const DESC_NOVA = 'DESC-NOVA-SINTETICA';
const DESC_ANTIGA = 'DESC-ANTIGA-SINTETICA';
const TITULO = 'TITULO-SINTETICO';

let stub: TalentumV2Stub;
let local: Map<string, string>;
let gerar: jest.Mock;

function seed(id: string, myRole: 'OWNER' | 'VIEWER') {
  stub.seed({
    _id: id,
    name: `${TITULO} ${id}`,
    myRole,
    description: DESC_ANTIGA,
    questions: [{ questionId: `q-${id}`, question: '¿Experiencia?', responseType: ['text'], idealResponse: 'sí', weight: 5, required: true, analyzed: true, earlyStoppage: false }],
  });
}
const writes = () => stub.calls.filter((c) => c.method !== 'GET' && c.path !== '/auth/login');

async function ports(): Promise<RegenPorts> {
  return {
    listarCandidatos: async () => [
      { jobPostingId: 'jp-own-1', projectId: 'own-1' },
      { jobPostingId: 'jp-alheio', projectId: 'alheio-1' },
      { jobPostingId: 'jp-own-2', projectId: 'own-2' },
    ],
    talentum: await TalentumApiClient.create(),
    gerar,
    gravarLocal: async (id, d) => { local.set(id, d); },
  };
}

beforeEach(() => {
  stub = new TalentumV2Stub();
  seed('own-1', 'OWNER');
  seed('alheio-1', 'VIEWER');
  seed('own-2', 'OWNER');
  local = new Map();
  gerar = jest.fn().mockResolvedValue(DESC_NOVA);
  global.fetch = stub.asFetch();
  process.env.TALENTUM_API_EMAIL = 'stub-user-e2e-only';
  process.env.TALENTUM_API_PASSWORD = 'stub-key-e2e-only';
  process.env.TALENTUM_API_BASE_URL = 'http://stub.invalid';
});
afterEach(() => {
  global.fetch = originalFetch;
  process.env = { ...envBackup };
});

describe('regen-talentum-description-sem-patologia', () => {
  it('--dry-run é o padrão: 0 escrita no Talentum, 0 Gemini, 0 gravação local; projeto alheio em skipped', async () => {
    const { apply } = parseArgs([]);
    expect(apply).toBe(false);

    const out = await regenerarDescricoes(await ports(), apply);

    expect(out).toEqual([
      { job_posting_id: 'jp-own-1', status: 'dry_run' },
      { job_posting_id: 'jp-alheio', status: 'skipped' },
      { job_posting_id: 'jp-own-2', status: 'dry_run' },
    ]);
    expect(writes()).toHaveLength(0);
    expect(gerar).not.toHaveBeenCalled();
    expect(local.size).toBe(0);
    expect(stub.calls.length).toBeGreaterThan(0); // não-vazio: o dry-run LEU o Talentum (checou a posse)
  });

  it('--apply escreve só nos projetos nossos; o alheio fica skipped, sem nenhuma escrita nele', async () => {
    const out = await regenerarDescricoes(await ports(), parseArgs(['--apply']).apply);

    expect(out).toEqual([
      { job_posting_id: 'jp-own-1', status: 'updated' },
      { job_posting_id: 'jp-alheio', status: 'skipped' },
      { job_posting_id: 'jp-own-2', status: 'updated' },
    ]);
    const w = writes();
    expect(w.length).toBeGreaterThan(0); // não-vazio: houve PUT/PATCH de fato
    expect(w.every((c) => /^\/projects\/own-[12]\//.test(c.path))).toBe(true);
    expect(w.some((c) => c.path.includes('alheio-1'))).toBe(false);
    expect(stub.projects.get('own-1')!.description).toBe(DESC_NOVA);
    expect(stub.projects.get('own-2')!.description).toBe(DESC_NOVA);
    expect(stub.projects.get('alheio-1')!.description).toBe(DESC_ANTIGA);
    expect([...local.keys()].sort()).toEqual(['jp-own-1', 'jp-own-2']);
    expect(gerar).toHaveBeenCalledTimes(2); // nem gera (Gemini) para o alheio
  });

  it('a saída tem SÓ job_posting_id e status — sem descrição, título ou erro', async () => {
    const out = await regenerarDescricoes(await ports(), true);
    const texto = out.map((l) => JSON.stringify(l)).join('\n');

    for (const l of out) expect(Object.keys(l).sort()).toEqual(['job_posting_id', 'status']);
    expect(texto).not.toContain('SINTETIC');
  });

  it('falha ao gerar: status failed, nada escrito no Talentum nem local', async () => {
    gerar.mockRejectedValue(new Error(`erro com ${DESC_ANTIGA}`));

    const out = await regenerarDescricoes(await ports(), true);

    expect(out.map((l) => l.status)).toEqual(['failed', 'skipped', 'failed']);
    expect(writes()).toHaveLength(0);
    expect(local.size).toBe(0);
    expect(JSON.stringify(out)).not.toContain('SINTETIC');
  });

  it('--apply e --dry-run juntos são recusados', () => {
    expect(() => parseArgs(['--apply', '--dry-run'])).toThrow('excludentes');
  });
});
