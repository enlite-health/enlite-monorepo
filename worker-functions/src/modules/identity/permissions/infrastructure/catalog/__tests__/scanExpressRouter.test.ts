/**
 * Router SINTÉTICO, mas Express de VERDADE: a varredura anda em `_router.stack`,
 * uma estrutura interna do framework. Um mock desse formato provaria que o
 * código lê o mock, não que lê o Express — e é justamente na forma real
 * (sub-router montado, parâmetro na rota, middleware sem rota) que ele quebra.
 */

import express, { Router, type RequestHandler } from 'express';
import {
  cellsForaDeRota,
  declaredCells,
  mountPathOf,
  scanExpressRouter,
  undeclaredRoutes,
} from '../scanExpressRouter';
import { markPermissionHandler, readPermissionMetadata, exemptHandler, readExemptMetadata } from '../permissionMetadata';
import { CELL_DESCRIPTION } from '../../../domain/PermissionCell';

const ok: RequestHandler = (_req, res) => res.json({});

/** Simula o que o `requirePermission` do grupo 3 vai fazer: carimbar o guard. */
function guard(resource: string, action: string): RequestHandler {
  return markPermissionHandler(((_req, _res, next) => next()) as RequestHandler, { resource, action });
}

function buildApp(): express.Express {
  const app = express();

  const workers = Router();
  workers.get('/', guard('worker', 'read'), ok);
  workers.get('/:id', guard('worker_pii', 'read'), ok);
  workers.delete('/:id', guard('worker', 'delete'), ok);
  workers.post('/sem-declaracao', ok); // a rota que o teste de rotas tem que pegar

  const nested = Router();
  nested.patch('/:tagId', guard('worker', 'write'), ok);
  workers.use('/tags', nested);

  // Guards ENCADEADOS de recursos DIFERENTES — o molde do achado pós-#391
  // (`activate-recruitment`: `patient_services:update` → `vacancy:update`).
  workers.post('/duas-celulas', guard('worker', 'update'), guard('vacancy', 'update'), ok);
  // Dois guards com a MESMA célula (repetição por engano) — exercita o dedup
  // de `cellsOfRoute`, não o de `declaredCells` (que dedup entre ROTAS).
  workers.post('/celula-repetida', guard('worker', 'update'), guard('worker', 'update'), ok);

  // sub-router montado num caminho COM parâmetro — o Express guarda isso só na
  // regexp da camada, e é onde a reconstrução do caminho costuma sair errada
  const candidatos = Router();
  candidatos.get('/', guard('funnel', 'read'), ok);
  app.use('/api/admin/vacancies/:vacancyId/candidates', candidatos);

  app.use('/api/admin/workers', workers);
  app.get('/health', ok); // fora do domínio governado
  app.use('/api/docs', guard('api_docs', 'read')); // middleware montado COM célula
  return app;
}

describe('scanExpressRouter', () => {
  const routes = scanExpressRouter(buildApp());
  const find = (method: string, path: string) =>
    routes.find((route) => route.method === method && route.path === path);

  it('encontra rota de sub-router com o caminho de montagem reconstruído', () => {
    expect(find('GET', '/api/admin/workers')?.cell).toEqual({ resource: 'worker', action: 'read' });
    expect(find('GET', '/api/admin/workers/:id')?.cell).toEqual({ resource: 'worker_pii', action: 'read' });
    expect(find('DELETE', '/api/admin/workers/:id')?.cell).toEqual({ resource: 'worker', action: 'delete' });
  });

  it('desce em sub-router aninhado (router dentro de router)', () => {
    expect(find('PATCH', '/api/admin/workers/tags/:tagId')?.cell).toEqual({
      resource: 'worker',
      action: 'write',
    });
  });

  it('reconstrói o caminho de montagem com parâmetro (:vacancyId)', () => {
    expect(find('GET', '/api/admin/vacancies/:vacancyId/candidates')?.cell).toEqual({
      resource: 'funnel',
      action: 'read',
    });
  });

  it('inclui middleware montado com célula como entrada USE', () => {
    expect(find('USE', '/api/docs')?.cell).toEqual({ resource: 'api_docs', action: 'read' });
  });

  it('`cells` traz TODAS as células da rota, na ordem dos guards — não só a 1ª (achado pós-#391)', () => {
    expect(find('POST', '/api/admin/workers/duas-celulas')?.cells).toEqual([
      { resource: 'worker', action: 'update' },
      { resource: 'vacancy', action: 'update' },
    ]);
    // `cell` continua sendo só a 1ª, por compatibilidade.
    expect(find('POST', '/api/admin/workers/duas-celulas')?.cell).toEqual({ resource: 'worker', action: 'update' });
  });

  it('dois guards com a MESMA célula na MESMA rota não duplicam em `cells`', () => {
    expect(find('POST', '/api/admin/workers/celula-repetida')?.cells).toEqual([
      { resource: 'worker', action: 'update' },
    ]);
  });

  it('lista rota sem declaração — a entrada do teste deny-when-undeclared', () => {
    const semDeclaracao = undeclaredRoutes(routes, (route) => route.path.startsWith('/api/admin'));
    expect(semDeclaracao.map((route) => `${route.method} ${route.path}`)).toEqual([
      'POST /api/admin/workers/sem-declaracao',
    ]);
    // `/health` não é do domínio governado — não pode aparecer
    expect(undeclaredRoutes(routes, (route) => route.path.startsWith('/api/admin'))
      .some((route) => route.path === '/health')).toBe(false);
  });

  it('declaredCells deduplica e ordena — é o que vai para o catálogo', () => {
    // ⚠️ ACHADO FORA DO ESCOPO deste PR (não consertado aqui — fica para
    // decisão à parte): `declaredCells` só lê `route.cell` (a 1ª), igual o
    // oráculo fazia antes do achado pós-#391 — então `vacancy:update`, a 2ª
    // célula de `/duas-celulas`, NÃO aparece aqui hoje. Sem impacto prático
    // observado porque `vacancy:update` já é declarado por outras rotas
    // (ex.: `PUT /vacancies/:id`); mas uma rota cuja 2ª célula fosse a ÚNICA
    // fonte de um recurso ficaria fora do catálogo em silêncio. Mesma classe
    // do achado do oráculo, função diferente (`declaredCells` x `cellsOfRoute`).
    expect(declaredCells(routes).map((cell) => `${cell.resource}:${cell.action}`)).toEqual([
      'api_docs:read',
      'funnel:read',
      'worker:delete',
      'worker:read',
      'worker:update',
      'worker:write',
      'worker_pii:read',
    ]);
  });

  it('alvo cujo acesso a `router` LANÇA (getter de depreciação do Express 4) não derruba a varredura', () => {
    const armadilha = {
      get router(): never {
        throw new Error("'app.router' is deprecated!");
      },
    };
    expect(scanExpressRouter(armadilha as never)).toEqual([]);
  });

  it('app sem router montado devolve lista vazia (e não explode)', () => {
    expect(scanExpressRouter(express())).toEqual([]);
    expect(scanExpressRouter(Router())).toEqual([]);
  });
});

describe('mountPathOf — camadas fora do feitio comum', () => {
  it('camada sem regexp ou montada na raiz não contribui caminho', () => {
    expect(mountPathOf({})).toBe('');
    expect(mountPathOf({ regexp: Object.assign(/^\/?(?=\/|$)/, { fast_slash: true }) })).toBe('');
  });

  it('parâmetro sem `keys` correspondente vira `:param` em vez de sumir', () => {
    const regexp = /^\/api\/x(?:\/([^/]+?))\/y\/?(?=\/|$)/ as RegExp & { fast_slash?: boolean };
    expect(mountPathOf({ regexp })).toBe('/api/x/:param/y');
  });
});

describe('rota registrada com vários caminhos e sem método', () => {
  it('uma rota com dois paths vira duas entradas', () => {
    const app = express();
    app.get(['/a', '/b'], guard('dashboard', 'read'), ok);
    const paths = scanExpressRouter(app).map((route) => route.path);
    expect(paths).toEqual(expect.arrayContaining(['/a', '/b']));
  });
});

describe('permissionMetadata', () => {
  it('carimba sem tornar a propriedade enumerável (não vaza em spread/log)', () => {
    const handler = markPermissionHandler(((_req, _res, next) => next()) as RequestHandler, {
      resource: 'patient',
      action: 'delete',
    });
    expect(readPermissionMetadata(handler)).toEqual({ resource: 'patient', action: 'delete' });
    expect(Object.keys(handler)).toEqual([]);
  });

  it('não confunde qualquer coisa com handler declarado', () => {
    expect(readPermissionMetadata(undefined)).toBeUndefined();
    expect(readPermissionMetadata({ resource: 'x' })).toBeUndefined();
    expect(readPermissionMetadata(() => undefined)).toBeUndefined();
  });
});

/**
 * Os ramos DEFENSIVOS da varredura (`?? []`, `|| '/'`, o empate no comparador).
 * Não são preciosismo de cobertura: é aqui que a varredura cai quando o router
 * tem forma inesperada — e uma varredura que quebra em silêncio significa
 * catálogo incompleto E guard cego, as duas proteções de uma vez.
 *
 * Camadas sintéticas de propósito NESTE bloco: o Express não produz camada sem
 * `stack`, sem `methods` ou com `path` ausente, e são exatamente essas formas
 * que os fallbacks existem para tolerar.
 */
describe('ramos defensivos da varredura', () => {
  function comCamadas(layers: unknown[]): ReturnType<typeof scanExpressRouter> {
    return scanExpressRouter({ _router: { stack: layers } } as never);
  }

  it('rota sem `stack` e sem `methods` vira USE, sem quebrar', () => {
    expect(comCamadas([{ route: { path: '/api/admin/x' } }])).toEqual([
      { method: 'USE', path: '/api/admin/x', cells: [], class: null },
    ]);
  });

  it('rota com `methods` todo false também vira USE', () => {
    expect(comCamadas([{ route: { path: '/x', methods: { get: false }, stack: [] } }])[0].method).toBe('USE');
  });

  it('rota sem `path` cai na raiz em vez de virar caminho vazio', () => {
    expect(comCamadas([{ route: { methods: { get: true }, stack: [] } }])).toEqual([
      { method: 'GET', path: '/', cells: [], class: null },
    ]);
  });

  it('middleware com célula montado na RAIZ vira `/` (e não caminho vazio)', () => {
    const cell = { resource: 'api_docs', action: 'read' };
    const handle = markPermissionHandler(((_req, _res, next) => next()) as RequestHandler, cell);
    expect(comCamadas([{ handle, regexp: Object.assign(/^\/?$/, { fast_slash: true }) }])).toEqual([
      { method: 'USE', path: '/', cell, cells: [cell], class: null },
    ]);
  });

  it('mountPathOf devolve vazio para regexp que resolve na raiz', () => {
    expect(mountPathOf({ regexp: /^\/(?=\/|$)/ } as never)).toBe('');
  });

  it('duas rotas com a MESMA célula colapsam em uma entrada', () => {
    // E é por isso que o ramo de empate do comparador é inalcançável: o dedup
    // por chave acontece ANTES do sort, então nunca há dois itens iguais para
    // comparar — com uma entrada só, o comparador nem chega a ser chamado.
    const cell = { resource: 'worker', action: 'read' };
    const rotas = [
      { method: 'GET', path: '/a', cell },
      { method: 'GET', path: '/b', cell },
    ];
    // A asserção é sobre a DEDUPE, que é o que este caso prova. A `description`
    // que o `declaredCells` passou a preencher (C2 da F2) é contrato de outro
    // caso, logo abaixo — travar a forma do objeto aqui faria este teste
    // reprovar toda vez que uma definição de célula nova fosse escrita.
    expect(declaredCells(rotas)).toHaveLength(1);
    expect(declaredCells(rotas)[0]).toMatchObject(cell);
  });
});

describe('declaredCells — a definição da célula chega ao catálogo (C2 da F2)', () => {
  const rota = (resource: string, action: string, description?: string) => ({
    method: 'GET',
    path: `/api/admin/${resource}`,
    cell: { resource, action, ...(description ? { description } : {}) },
  });

  it('célula SEM descrição na rota sai com a definição do vocabulário', () => {
    const [c] = declaredCells([rota('worker_contact', 'read')] as never);
    expect(c.description).toBe(CELL_DESCRIPTION['worker_contact:read']);
    expect(c.description).toContain('telefone');
  });

  it('o que a ROTA declara ganha do vocabulário — a rota conhece o caso particular', () => {
    const [c] = declaredCells([rota('worker_pii', 'read', 'só nesta rota')] as never);
    expect(c.description).toBe('só nesta rota');
  });

  it('célula sem definição em lugar nenhum sai `null`, nunca `undefined`', () => {
    const [c] = declaredCells([rota('coisa_nova', 'read')] as never);
    expect(c.description).toBeNull();
  });

  it('a definição NÃO se perde na dedupe de duas rotas com a mesma célula', () => {
    const cs = declaredCells([rota('worker_pii', 'read'), rota('worker_pii', 'read')] as never);
    expect(cs).toHaveLength(1);
    expect(cs[0].description).toBe(CELL_DESCRIPTION['worker_pii:read']);
  });
});

describe('cellsForaDeRota — a 2ª fonte do catálogo (B1 do gate `revisao-pr`)', () => {
  /**
   * 🔴 O conjunto é FIXO de propósito. Célula que o código enforça abaixo da
   * rota e ninguém declarar não existe em `iam.permissions` — o painel não a
   * oferece, ninguém a recebe, e no flip a projeção redige para TODO MUNDO.
   * Se alguém escrever uma definição nova em `CELL_DESCRIPTION` sem rota, este
   * caso fica vermelho e obriga a decisão a ser consciente.
   */
  it('as células sem rota são EXATAMENTE `worker_contact:read`, `worker:disable`, os containers de paciente (D286) e as ferramentas da D116', () => {
    const deRota = declaredCells([
      { method: 'GET', path: '/w', cell: { resource: 'worker', action: 'read' } },
      { method: 'GET', path: '/d', cell: { resource: 'worker_pii', action: 'read' } },
    ]);

    expect(cellsForaDeRota(deRota).map((c) => `${c.resource}:${c.action}`)).toEqual([
      'worker_contact:read',
      // Spec 025 (Fase 6, D402 item 4, 21/09) — decisão CONSCIENTE: `birthDate` viaja dentro do
      // PATCH /api/admin/workers/:id/profile (rota é `worker:update`), então a célula do dossiê
      // não tem `perm.require` própria — mesmo mecanismo de `patient_clinical:write` abaixo.
      'worker_pii:write',
      // D286 (06/09) — os blocos da Gestión a la Vista: projetados dentro de /dashboard/management
      // (sem rota própria); `dashboard_zones` TEM rota, mas o fixture deste teste não a declara.
      'dashboard_numbers:read',
      'dashboard_team:read',
      'dashboard_priorities:read',
      'dashboard_registrations:read',
      'dashboard_funnel:read',
      'dashboard_zones:read',
      // D286 fase 2 — endereço do prestador (ficha e mapa); o fixture de rota deste teste não declara o mapa
      'worker_address:read',
      'worker:disable',
      // D116 — ferramentas sem botão no painel (purga de teste, monitor sintético, docs); declaradas
      // em CELL_DESCRIPTION no sync main→stage de 06/09 para o painel não as mostrar sem texto.
      // `messaging:write` e `api_docs:read` REMOVIDAS (change `catalogo-de-permissoes-derivado-do-
      // codigo`, fase 1/Fase 2): órfãs, sem consumidor — ver `PermissionCell.ts`.
      'patient:delete',
      'integration:execute',
      'test_fixtures:execute',
      // D286 — os containers da ficha do paciente. A maioria É declarada por rota no app real
      // (endereços, serviços, diagnósticos, seções); aqui o fixture de rota não declara nenhuma,
      // então TODAS saem como complemento — e é isso que garante que nenhuma some do catálogo.
      // Os `:write` de container (identity/care_team/family/chat/coverage/address/services)
      // REMOVIDOS de `CELL_DESCRIPTION` (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1,
      // F8/F9): órfãos — cobertos pelos `:create`/`:update` explícitos abaixo.
      'patient_identity:read',
      'patient_clinical:read',
      'patient_clinical:write',
      'patient_care_team:read',
      'patient_family:read',
      'patient_chat:read',
      'patient_coverage:read',
      'patient_address:read',
      'patient_services:read',
      // 07/09 — o preço do serviço contratado deixou de ser "papel admin" e virou célula de DADO;
      // não é portão de rota (a rota abre com `patient_services:*`), então SÓ existe por aqui.
      'patient_contract_value:read',
      // spec 092: `daily_report:read` está na rota do painel; `daily_report_narrative:read` é decidida pelo use case com as células da request
      // (redação do texto clínico, `canReadDailyReportNarrative`) — sem `perm.require` próprio, por isso chega ao catálogo por aqui.
      'daily_report:read',
      'daily_report_narrative:read',
      // Spec 017 (08/09) — projeto terapêutico e os 2 catálogos: declaradas por rota no app real
      // (`adminTherapeuticProjectsRoutes.ts`); o fixture deste teste não as declara.
      // `patient_therapeutic_project:write` REMOVIDA (mesma change, F8/F9): órfã — coberta por
      // `patient_therapeutic_project:create`/`update` explícitos abaixo.
      'patient_therapeutic_project:read',
      // spec 018, PR-7 (13/09): `exportGate` chama `perm.require(...)` dentro de closure
      // condicional (`?purpose=export`) — o scanner NUNCA vê essa chamada (não é layer do
      // `route.stack`), então esta célula só existe no catálogo por `cellsForaDeRota`. Sem
      // esta linha em `CELL_DESCRIPTION`, o export nasce `deprecated_at` a cada sync/boot.
      'patient_therapeutic_project:export',
      // spec 048: `waive_contact` é checada no repositório do PT (`cells.includes`) e `incomplete_alert` pelo job de
      // lembretes (`iam.effective_permissions`) — nenhuma das duas é `perm.require` de rota, só `CELL_DESCRIPTION`.
      'patient_therapeutic_project:waive_contact',
      'patient_therapeutic_project:incomplete_alert',
      // Os `:write` dos catálogos terapêuticos (objectives/activities/segments) REMOVIDOS de
      // `CELL_DESCRIPTION` (mesma change, F8/F9): órfãos — cobertos pelos `:create`/`:update`
      // explícitos abaixo.
      'catalog_therapeutic_objectives:read',
      'catalog_therapeutic_activities:read',
      // Motivos de saída (492): mesma família, célula literal própria.
      'catalog_service_exit_reasons:read',
      'catalog_service_shift_templates:read',
      // spec 018, PR-8b (ADR-2/SUP-30): split write→create+update dos recursos. Nesta rodada
      // (A1) NENHUMA rota declara `create`/`update` ainda (routes só mudam no 8b.4) — por isso as
      // células novas só existem no catálogo por `cellsForaDeRota`, igual às demais linhas
      // acima. Ordem = ordem de inserção em `CELL_DESCRIPTION`. `worker:create` REMOVIDO em 21/09
      // (spec 024, D401): era só "criar tag" — órfão, coberto por `tag:create` abaixo; `worker`
      // mantém só `:update`.
      'patient:create', 'patient:update',
      'patient_address:create', 'patient_address:update', 'patient_address:delete',
      'patient_chat:create', 'patient_chat:update',
      // spec 134: who is staff in the patient's chat group, decided by the sync (`PgChatGroupReader`); no route.
      'patient_chat:join',
      // Spec 022 (chat interno por paciente, 20/09): as 5 células novas — 4 de
      // `patient_conversation` (família `admin.patients`) e `staff_directory:read`
      // (família `admin.users`). Ambas as rotas reais existem (`adminConversationRoutes.ts`,
      // `adminStaffDirectoryRoutes.ts`), mas o fixture de 2 rotas deste teste não as declara,
      // por isso aparecem aqui como as demais células de rota real.
      'patient_conversation:read', 'patient_conversation:create',
      'patient_conversation:update', 'patient_conversation:delete',
      // Spec 031 (02/10): aba "Documentos" — 4 células declaradas por rota real
      // (`patientDocumentsRoutes.ts`); o fixture de 2 rotas deste teste não as declara.
      'patient_document:read', 'patient_document:create', 'patient_document:update', 'patient_document:delete',
      // Spec 049 (F3): aba "Admissão" — 4 células declaradas por rota real (`adminAdmissionRoutes.ts`).
      'patient_admission:read', 'patient_admission:create', 'patient_admission:update', 'patient_admission:resend_message',
      // Spec 050 (F3): ensaio pago por reunião — célula própria (só Master), declarada em `adminAdmissionRoutes.ts`.
      'patient_admission:release_paid_rehearsal',
      // Spec 050 (F11): reprocesso do resumo — célula própria (Master + Admisión y Supervisión), declarada em `adminAdmissionRoutes.ts`.
      'patient_admission:retry_summary',
      // Spec 052 (F2): aba "Enquadre" da vaga — 4 células declaradas por rota real (`adminEnquadreEventRoutes.ts`).
      'enquadre_event:read', 'enquadre_event:create', 'enquadre_event:update', 'enquadre_result:update',
      // Spec 052 (F3): o resumo do evento — declarada em `adminEnquadreEventRoutes.ts` (download do PDF).
      'enquadre_summary:read',
      // Spec 055: tela Entrevistadores — declaradas em `adminInterviewHostRoutes.ts` (família admin.users).
      'interview_host:read', 'interview_host:update',
      // Spec 049 (F4): vínculo do Tactiq — 2 células `own_*` declaradas por rota real (`tactiqLinkRoutes.ts`).
      'own_tactiq_link:read', 'own_tactiq_link:create',
      // acesso-do-cliente (F1, T111): registro de vínculos de área — declaradas em `adminAreaMembershipRoutes.ts` (família admin.users).
      'area_membership:read', 'area_membership:write',
      // spec 077 (D795): "Celular perdido" — declarada em `workerDeviceRoutes.ts` (família admin.workers).
      'worker_device:revoke',
      'staff_directory:read',
      // Spec 022, Bloco 4 (fecho, 21/09): notificações in-app — `own_notifications:read|update`
      // (família `admin.users`). Mesma situação das 5 células acima: rota real existe
      // (`adminNotificationRoutes.ts`), mas o fixture de 2 rotas deste teste não a declara.
      'own_notifications:read', 'own_notifications:update',
      // Change 022-ux-mencao-e-notificacao, Rodada 2/R2-B (22/09): heartbeat de presença —
      // `own_presence:update` (família `admin.users`). Mesma situação: rota real existe
      // (`adminPresenceRoutes.ts`), mas o fixture de 2 rotas deste teste não a declara.
      'own_presence:update',
      'patient_identity:create', 'patient_identity:update',
      'patient_clinical:create', 'patient_clinical:update',
      'patient_care_team:create', 'patient_care_team:update',
      'patient_family:create', 'patient_family:update',
      'patient_coverage:create', 'patient_coverage:update',
      'patient_services:create',
      // Spec 058 (Parte A): as 11 células do cadastro de obra social/contratos/vínculo. TÊM rota no app real
      // (`adminInsuranceRoutes.ts`, e o POST do catálogo em `adminPatientsRoutes.ts`); o fixture deste teste não as declara.
      'catalog_insurance_providers:read',
      'catalog_insurance_providers:create',
      'catalog_insurance_providers:update',
      'insurance_provider_contacts:read',
      'insurance_provider_contacts:create',
      'insurance_provider_contacts:update',
      'insurance_contracts:read',
      'insurance_contracts:create',
      'insurance_contracts:update',
      'patient_contract_value:create',
      'insurance_provider_patients:read', 'patient_services:update',
      'patient_therapeutic_project:create', 'patient_therapeutic_project:update',
      'catalog_therapeutic_objectives:create', 'catalog_therapeutic_objectives:update',
      'catalog_therapeutic_activities:create', 'catalog_therapeutic_activities:update',
      'catalog_service_exit_reasons:create', 'catalog_service_exit_reasons:update',
      'catalog_service_shift_templates:create', 'catalog_service_shift_templates:update',
      'user_management:create', 'user_management:update',
      'vacancy:create', 'vacancy:update',
      'funnel:create', 'funnel:update',
      'talentum:create', 'talentum:update',
      'prescreening:create', 'prescreening:update',
      'prescreening_answers:read',
      'interview:create', 'interview:update',
      'messaging:create', 'messaging:update',
      'worker:update',
      'worker_document:create', 'worker_document:update',
      // Spec `anacare-conferencia-de-horas`, fase 1 (D344/D345, 15/09): DECLARADAS por rota real
      // em `anacareHoursRoutes.ts` (`perm.require('anacare_hours', 'read'|'validate')`) — o
      // fixture de 2 rotas deste teste não as declara, por isso aparecem aqui como as demais
      // células de rota real acima (mesmo padrão de `patient_therapeutic_project:*` etc.).
      'anacare_hours:read', 'anacare_hours:validate', 'anacare_hours:export',
      // cadeia Fase 10 (28/09) — quadro C: TEM rota própria (adminServiceTeamRoutes.ts, POST
      // …/team/reject|revert), mas o fixture deste teste não a declara — mesma classe de dashboard_zones:read/worker_address:read.
      'patient_service_team:update',
      // cadeia Fase 11 (28/09) — itinerário: TEM rota própria (adminItineraryWriteRoutes.ts), mas
      // o fixture deste teste não a declara — mesma classe de patient_service_team:update acima.
      'patient_itinerary:update',
      // Spec 024 (D1/D2/D401, 21/09): DECLARADAS por rota real em `adminWorkerRoutes.ts`
      // (`tag:*`) e `recruitmentRoutes.ts` (`recruitment_blocked:read`) — o fixture de 2 rotas
      // deste teste não as declara, por isso aparecem aqui como as demais células de rota real
      // acima (mesmo padrão de `anacare_hours:*`).
      'tag:read', 'tag:create', 'tag:update', 'tag:delete',
      'recruitment_blocked:read',
      // Spec 029 (prompts de IA): descrição em CELL_DESCRIPTION; a rota real é adminAiPromptRoutes.
      'ai_prompt:read', 'ai_prompt:update',
      // Spec 078 (pedidos do Sol): descrição em CELL_DESCRIPTION; a rota real é adminPedidosIaRoutes.
      'pedidos_ia:read', 'pedidos_ia:decidir',
      // Spec 082 (painel de custos): descrição em CELL_DESCRIPTION; a rota real é adminCostsRoutes.
      'platform_costs:read',
      // Spec 081 (T064): descrição em CELL_DESCRIPTION; a rota real é recruitmentRoutes.ts (T064b).
      'recruitment_activity_per_person:read',
      // Spec 086 (Luz prueba): descrição em CELL_DESCRIPTION; a rota real é adminLuzPruebaRoutes (fora do fixture de 2 rotas).
      'luz_prueba:chat',
      // Emenda 077 §5.4 (F-g): SEM rota por desenho — o consumidor é `PresenceAlertRecipients` (`cells.includes('presence_alert:receive')`), que decide quem recebe o alerta.
      'presence_alert:receive',
      // Change reporte-diario-pendente-om-cifra (D840): SEM rota por desenho — o consumidor é `DailyReportPendingRecipients` (`cells.includes('daily_report_pending:receive')`).
      'daily_report_pending:receive',
      // Emenda 077 §6: descrição em CELL_DESCRIPTION; a rota real é adminPresenceReviewRoutes (fora do fixture de 2 rotas).
      'presence_exception:review',
      // Spec 126 F5: descrição em CELL_DESCRIPTION; a rota real é adminPresenceTimeRoutes (fora do fixture de 2 rotas).
      'presence_time:request', 'presence_time:decide',
      // Spec 126 F8: descrição em CELL_DESCRIPTION; a rota real é adminPayrollPeriodRoutes (fora do fixture de 2 rotas).
      'payroll_period:close', 'payroll_period:reopen',
      // Spec 080 (assistentes no app): 13 células com descrição em CELL_DESCRIPTION; as rotas reais vivem no
      // assistants-service (não neste fixture de 2 rotas), então saem aqui como complemento.
      'assistant_maria:chat', 'assistant_lucero:chat', 'assistant_candela:chat',
      'assistant_scoreboard:read', 'assistant_escalation:register',
      'knowledge_public:read', 'knowledge_recruitment:read', 'knowledge_clinical:read',
      'knowledge_financial:read', 'knowledge_management:read', 'knowledge_coordination:read',
      'knowledge_technical:read', 'knowledge_product_meetings:read',
      // Spec 051 (F1): trocar o status do paciente por FORA da FSM — uma célula por destino; o
      // consumidor é `decidirTrocaForaDoFluxo` (domínio), sem `perm.require` de rota neste PR.
      'patient_status:move_to_on_hold',
      'patient_status:move_to_suspended',
      'patient_status:move_to_alta',
      'patient_status:move_to_discharged',
      // Spec 078 (M2): as 2 células da Luz como agente — consumidor é a porta MCP (`AgentCapabilityCells` + `AgentCellGuard`), sem rota REST.
      'worker_application:create',
      'handover:create',
      // Spec 124: célula do conector claude.ai (BI) — consumidor é o guard da porta MCP (`DbQueryAccessGuard`), sem rota REST.
      'mcp_db_query:read',
    ]);
  });

  it('cada uma chega ao catálogo COM a definição escrita — é ela que o painel mostra', () => {
    const fora = cellsForaDeRota([]);
    const contato = fora.find((c) => c.resource === 'worker_contact');

    expect(contato?.description).toContain('CONTATO do prestador');
    expect(fora.every((c) => (c.description ?? '').length > 0)).toBe(true);
  });

  it('o que a ROTA já declarou não é repetido — a rota conhece o caso particular', () => {
    const deRota = declaredCells([
      { method: 'GET', path: '/c', cell: { resource: 'worker_contact', action: 'read', description: 'só nesta rota' } },
    ]);

    const fora = cellsForaDeRota(deRota);

    expect(fora.map((c) => `${c.resource}:${c.action}`)).not.toContain('worker_contact:read');
    expect(fora.map((c) => `${c.resource}:${c.action}`)).toContain('worker:disable');
  });

  it('🔴 varredura VAZIA não é mascarada — a fusão do wiring devolve vazio', () => {
    // O `SyncPermissionCatalogUseCase` aborta fail-closed com lista vazia. Se a
    // fusão somasse as de código incondicionalmente, varredura vazia chegaria
    // como "4 células" e o sync descontinuaria as 40 de rota de uma vez. Este
    // caso reproduz a expressão do wiring.
    const deRota = declaredCells([]);
    const paraSincronizar = deRota.length === 0 ? [] : [...deRota, ...cellsForaDeRota(deRota)];

    expect(deRota).toEqual([]);
    expect(paraSincronizar).toEqual([]);
    // E a 2ª fonte SOZINHA não é vazia — é isso que tornaria o mascaramento possível.
    expect(cellsForaDeRota(deRota).length).toBeGreaterThan(0);
  });
});

describe('isenção declarada na montagem (exemptHandler)', () => {
  it('a varredura lê a marca de isenção da rota, em qualquer posição da pilha', () => {
    const app = express();
    app.get('/v1/self', (_req, _res, next) => next(), exemptHandler('self'), (_req, res) => res.end());
    app.get('/v1/nada', (_req, res) => res.end());
    const rotas = scanExpressRouter(app);
    expect(rotas.find((r) => r.path === '/v1/self')?.exempt).toEqual({ reason: 'self' });
    expect(rotas.find((r) => r.path === '/v1/nada')?.exempt).toBeUndefined();
  });

  it('readExemptMetadata só lê função — string, objeto e undefined devolvem undefined', () => {
    expect(readExemptMetadata('x')).toBeUndefined();
    expect(readExemptMetadata({})).toBeUndefined();
    expect(readExemptMetadata(undefined)).toBeUndefined();
    expect(readExemptMetadata(exemptHandler('r'))).toEqual({ reason: 'r' });
  });

  it('o handler isento é passthrough: chama next() e não responde', () => {
    const next = jest.fn();
    exemptHandler('r')({} as never, {} as never, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
