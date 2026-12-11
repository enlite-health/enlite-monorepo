/**
 * teardown.ts — fecha a execução: apaga POR ID o que o ledger registrou, PROVA que sumiu
 * e acusa o que escapou do registro. Qualquer pendência = Error (execução VERMELHA).
 *
 * Nada aqui engole erro: cada chamada que não der o status esperado vira uma linha de
 * problema com tipo, id e status HTTP. Só ids/tipos/status/contagens saem no texto —
 * nunca corpo de resposta (poderia ecoar PII).
 *
 * Ordem (filho → pai): vagas e workers pela rota por-id (que leva os filhos: candidaturas,
 * encuadres, outbox…), depois os pacientes (a purga do paciente leva o que ficou pendurado).
 * A faxina GLOBAL (`POST /cleanup` sem `ids`) NUNCA é chamada por aqui.
 */
import { idsOf, readLedger, type LedgerEntry } from './ledger';

interface Res {
  status(): number;
  json(): Promise<any>;
}

/** Subconjunto de APIRequestContext que o teardown usa (facilita testar sem rede). */
export interface TeardownApi {
  get(url: string): Promise<Res>;
  post(url: string, options: { data: unknown }): Promise<Res>;
  delete(url: string): Promise<Res>;
}

const DETAIL_URL = {
  jobPosting: (id: string) => `/api/admin/vacancies/${id}`,
  worker: (id: string) => `/api/admin/workers/${id}`,
  patient: (id: string) => `/api/admin/patients/${id}`,
} as const;

const SCAN_LIMIT = 50;
const SCAN_MAX_PAGES = 10;

/** Apaga por id e devolve as linhas de problema (vazio = tudo apagado e provado). */
async function purgeByIds(api: TeardownApi, entries: LedgerEntry[]): Promise<string[]> {
  const problems: string[] = [];
  const jobPostings = idsOf(entries, 'jobPosting');
  const workers = idsOf(entries, 'worker');

  if (jobPostings.length || workers.length) {
    const res = await api.post('/api/admin/test-fixtures/cleanup', { data: { ids: { jobPostings, workers } } });
    if (res.status() < 200 || res.status() > 299) {
      problems.push(`cleanup por id respondeu HTTP ${res.status()} (jobPostings=${jobPostings.length} workers=${workers.length})`);
    } else {
      const remaining = (await res.json())?.data?.remaining ?? {};
      for (const id of remaining.jobPostings ?? []) problems.push(`jobPosting ${id} ainda existe (remaining do cleanup)`);
      for (const id of remaining.workers ?? []) problems.push(`worker ${id} ainda existe (remaining do cleanup)`);
    }
  }

  for (const id of idsOf(entries, 'patient')) {
    const res = await api.delete(`/api/admin/patients/${id}`);
    // 404 = o próprio teste já purgou (a releitura abaixo confirma); o resto fora de 2xx é problema.
    if ((res.status() < 200 || res.status() > 299) && res.status() !== 404) {
      problems.push(`DELETE patient ${id} respondeu HTTP ${res.status()}`);
    }
  }

  // Releitura de CADA id: só 404 prova que sumiu.
  for (const e of entries) {
    const status = (await api.get(DETAIL_URL[e.kind](e.id))).status();
    if (status !== 404) problems.push(`${e.kind} ${e.id} NÃO sumiu: releitura respondeu HTTP ${status} (esperado 404)`);
  }
  return problems;
}

/**
 * Rede de segurança: vaga/worker is_test nascido DESDE o início desta execução e fora do
 * ledger = um ponto de criação escapou do helper. Varre do mais novo para o mais velho e
 * para no primeiro mais velho que `startedAt` (as listas vêm em created_at DESC).
 */
async function findEscaped(api: TeardownApi, known: LedgerEntry[], startedAt: number): Promise<string[]> {
  const knownIds = new Set(known.map((e) => e.id));
  const escaped: string[] = [];

  const rowsOf = (body: any): any[] => (Array.isArray(body?.data) ? body.data : (body?.data?.workers ?? []));

  for (const kind of ['jobPosting', 'worker'] as const) {
    const base = kind === 'jobPosting' ? '/api/admin/vacancies?include_baja=true' : '/api/admin/workers?';
    scan: for (let page = 0; page < SCAN_MAX_PAGES; page++) {
      const list = await api.get(`${base}${base.endsWith('?') ? '' : '&'}limit=${SCAN_LIMIT}&offset=${page * SCAN_LIMIT}`);
      if (list.status() !== 200) {
        escaped.push(`varredura de ${kind} falhou: lista respondeu HTTP ${list.status()} (rede de segurança não pôde conferir)`);
        break;
      }
      const rows = rowsOf(await list.json());
      if (rows.length === 0) break;
      for (const row of rows) {
        if (knownIds.has(row.id)) continue; // do ledger: já provado acima
        const older = (iso: unknown) => Date.parse(String(iso)) < startedAt;
        // A lista de workers traz createdAt (barato); a de vagas não — aí o detalhe decide.
        if (row.createdAt !== undefined && older(row.createdAt)) break scan; // lista é DESC: o resto é mais velho
        const d = await api.get(DETAIL_URL[kind](row.id));
        if (d.status() !== 200) {
          escaped.push(`${kind} ${row.id}: detalhe respondeu HTTP ${d.status()} (não deu para conferir)`);
          continue;
        }
        const body = (await d.json())?.data ?? {};
        const createdAt = body.created_at ?? body.createdAt ?? row.createdAt;
        if (createdAt === undefined || Number.isNaN(Date.parse(createdAt))) {
          escaped.push(`${kind} ${row.id}: sem created_at legível (não deu para conferir)`);
          continue;
        }
        if (older(createdAt)) break scan;
        if ((body.is_test ?? body.isTest) === true) {
          escaped.push(`${kind} ${row.id} is_test criado nesta execução e FORA do registro (ponto de criação sem helper)`);
        }
      }
      if (rows.length < SCAN_LIMIT) break;
    }
  }
  escaped.push(...(await findEscapedPatients(api, knownIds, startedAt)));
  return escaped;
}

/**
 * Pacientes is_test nascidos desde o início da execução e fora do ledger. A lista (created_at DESC)
 * já traz `isTest` e `createdAt`, então não precisa de detalhe por id. Rota de leitura já existente
 * (a mesma do sweeper). Encuadre NÃO entra: não há rota de leitura global por criação — os que
 * pendem de vaga/worker/paciente do ledger morrem com o pai (a releitura 404 do pai prova), e os
 * que pendem de pai fora do ledger aparecem como o pai acusado aqui ou em `findEscaped`.
 */
async function findEscapedPatients(api: TeardownApi, knownIds: Set<string>, startedAt: number): Promise<string[]> {
  const escaped: string[] = [];
  for (let page = 0; page < SCAN_MAX_PAGES; page++) {
    const list = await api.get(`/api/admin/patients?limit=${SCAN_LIMIT}&offset=${page * SCAN_LIMIT}`);
    if (list.status() !== 200) {
      escaped.push(`varredura de patient falhou: lista respondeu HTTP ${list.status()} (rede de segurança não pôde conferir)`);
      break;
    }
    const rows: any[] = (await list.json())?.data ?? [];
    if (rows.length === 0) break;
    for (const row of rows) {
      if (knownIds.has(row.id)) continue;
      const createdAt = Date.parse(String(row.createdAt));
      if (Number.isNaN(createdAt)) {
        if (row.isTest === true) escaped.push(`patient ${row.id}: sem createdAt legível (não deu para conferir)`);
        continue;
      }
      if (createdAt < startedAt) return escaped; // lista é DESC: o resto é mais velho
      if (row.isTest === true) {
        escaped.push(`patient ${row.id} is_test criado nesta execução e FORA do registro (ponto de criação sem helper)`);
      }
    }
    if (rows.length < SCAN_LIMIT) break;
  }
  return escaped;
}

/** Entrada do globalTeardown: lê o ledger, apaga, relê, varre; lança se sobrar qualquer coisa. */
export async function teardownOrThrow(api: TeardownApi, ledgerDir: string, startedAt: number): Promise<void> {
  const entries = readLedger(ledgerDir);
  const problems = [...(await purgeByIds(api, entries)), ...(await findEscaped(api, entries, startedAt))];
  const counts = (['jobPosting', 'worker', 'patient'] as const).map((k) => `${k}=${idsOf(entries, k).length}`).join(' ');
  if (problems.length) {
    throw new Error(
      `[e2e-prod teardown] ${problems.length} pendência(s) em produção (registrados: ${counts}):\n- ${problems.join('\n- ')}`,
    );
  }
  console.log(`[e2e-prod teardown] ok — apagado e relido 404: ${counts}`);
}
