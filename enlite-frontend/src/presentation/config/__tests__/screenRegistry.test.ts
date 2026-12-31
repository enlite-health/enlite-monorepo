/**
 * screenRegistry × catálogo do back × rotas do App — as três réguas que impedem o mapa por tela
 * de mentir (D286):
 *  1. toda célula listada por uma tela EXISTE no catálogo do back (fixture gerada do código);
 *  2. toda rota de tela existe em `App.tsx` (tela fantasma = bloco morto no painel);
 *  3. a tabela de "quem consome" é derivada do registro, e célula compartilhada aparece nas duas.
 * O que o back tem e nenhuma tela lista NÃO reprova — cai em "Outras células" (celulasForaDasTelas),
 * e o teste só exige que isso seja pequeno e nomeado, para a lista não crescer calada.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fixture from '../../../test/fixtures/permission-catalog.json';
import { SCREEN_REGISTRY, cellsOfScreen, containersOfTab, screenById, screenByRoute, screensByCell } from '../screenRegistry';
import { celulasForaDasTelas } from '@presentation/components/features/access/screenTreeModel';

const CATALOGO = new Set<string>(fixture.cells);
const APP_TSX = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');

function todasAsCelulas(): Map<string, string[]> {
  return screensByCell(SCREEN_REGISTRY);
}

describe('SCREEN_REGISTRY — paridade com o catálogo do back', () => {
  it('🔴 toda célula de toda tela existe no catálogo (fixture derivada do código do back)', () => {
    const orfas = [...todasAsCelulas().keys()].filter((c) => !CATALOGO.has(c));
    expect(orfas, `células que o back não conhece: ${JSON.stringify(orfas)}`).toEqual([]);
  });

  it('toda célula é `recurso:ação` e o recurso do container é o das suas células', () => {
    for (const s of SCREEN_REGISTRY) {
      for (const cell of s.cells ?? []) expect(cell).toMatch(/^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/);
      for (const ct of s.containers ?? []) {
        for (const cell of ct.cells) expect(cell.startsWith(`${ct.resource}:`)).toBe(true);
        if (ct.tabs) for (const tab of ct.tabs) expect(s.tabs, `${s.id}/${ct.id}: aba ${tab} não declarada`).toContain(tab);
      }
    }
  });

  it('ids de tela são únicos e cada tela lista ao menos uma célula', () => {
    const ids = SCREEN_REGISTRY.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SCREEN_REGISTRY) {
      const n = (s.cells?.length ?? 0) + (s.containers ?? []).reduce((acc, ct) => acc + ct.cells.length, 0);
      expect(n, `${s.id} sem célula`).toBeGreaterThan(0);
    }
  });

  it('o que o back tem e nenhuma tela lista é pequeno e NOMEADO (vai para "Outras células")', () => {
    const catalog = [{ category: 'x', cells: [...CATALOGO].map((k) => { const [resource, action] = k.split(':'); return { resource, action, category: 'x', ownerService: 'wf' }; }) }];
    expect(celulasForaDasTelas(catalog)).toEqual([
      // sem consumidor no front (ui-gate-debt.json), ferramentas de operação sem tela, ou
      // decididas no back abaixo da rota (worker:disable). As linhas `write` dos recursos
      // splitados (PR-8b/ADR-2) e `api_docs:read` NÃO aparecem mais aqui — não é que nenhuma
      // tela as liste, é que foram REMOVIDAS de `CELL_DESCRIPTION` por serem órfãs (change
      // `catalogo-de-permissoes-derivado-do-codigo`, commits `84b1ecb2`/`8991d670`/`eecb35e8`):
      // 12 `:write` de recurso splitado + `api_docs:read`, 13 chaves, já fora do catálogo do
      // back (fixture `permission-catalog.json` regenerada) — cobertas por `create`/`update`
      // explícitos onde existem.
      'analytics:export',
      'analytics:read',
      // Spec 080 — Master-only, sem tela (widget flutuante de assistentes, não é rota/tela do registry).
      'assistant_candela:chat',
      'assistant_escalation:register',
      'assistant_lucero:chat',
      'assistant_maria:chat',
      'assistant_scoreboard:read',
      // Alerta do informe diário pendente (change reporte-diario-pendente-om-cifra): `daily_report_pending:receive` decide só quem RECEBE o aviso à coordenação; sem tela, sem rota.
      'daily_report_pending:receive',
      'funnel:write',
      // Spec 078 (M2) — célula do AGENTE (grupo `AGENT`), sem tela: consumida só pela porta MCP da Luz (AGENT_CAPABILITY_CELLS).
      'handover:create',
      'interview:create',
      'interview:delete',
      'interview:read',
      'interview:update',
      'interview:write',
      // Spec 080 — Master-only, sem tela (widget flutuante de assistentes, não é rota/tela do registry).
      'knowledge_clinical:read',
      'knowledge_coordination:read',
      'knowledge_financial:read',
      'knowledge_management:read',
      'knowledge_product_meetings:read',
      'knowledge_public:read',
      'knowledge_recruitment:read',
      'knowledge_technical:read',
      // Spec 086 — Master-only, sem tela: aba "Luz (prueba)" do widget de assistentes (não é rota/tela do registry).
      'luz_prueba:chat',
      // Spec 124 (#1079) — célula do conector de BI do claude.ai (MCP read-only), sem tela no painel.
      'mcp_db_query:read',
      // Spec 022, Bloco 4 (D-22, citação literal): `own_notifications:*` não tem tela própria
      // no registry (o sino não é uma rota de `App.tsx`, e o teste do registry exige `route`
      // existente) — fica SEM entrada dedicada por desenho do próprio mecanismo, mesmo
      // tratamento já dado a `staff_directory:read` logo abaixo.
      'own_notifications:read',
      'own_notifications:update',
      // Spec 022, Rodada 2 (migrations 465/466): `own_presence:update` é o heartbeat de presença
      // (popup de menção estilo ClickUp) — MESMA categoria de `own_notifications:*` acima, sem
      // rota própria em `App.tsx` por desenho (não é uma tela, é uma chamada de fundo).
      'own_presence:update',
      'patient:write',
      'patient_clinical:write',
      'patient_service_team:update',
      // Spec 051 (F1): trocar o status do paciente por fora da FSM. Decidida no back por
      // `decidirTrocaForaDoFluxo`; a tela (PR-C) só mostra o destino que a lista do servidor trouxer.
      'patient_status:move_to_alta',
      'patient_status:move_to_discharged',
      'patient_status:move_to_on_hold',
      'patient_status:move_to_suspended',
      // Spec 048: destinatário do aviso do 12º dia (consulta por célula no job) — não controla elemento de tela.
      'patient_therapeutic_project:incomplete_alert',
      // Spec 126 (F6/F8): consumidas DENTRO da tela `presenceReview` (botões de ajuste de hora e de fechar/reabrir a folha), mas fora de `cells` do registry
      // de propósito: `cells` abre menu e rota pelo OU, e a tela inteira é guardada só por `presence_exception:review`.
      'payroll_period:close',
      'payroll_period:reopen',
      'prescreening:write',
      // Emenda 077 §5.4 (F-g): `presence_alert:receive` decide só quem RECEBE o aviso à coordenação (resolvedor no back); sem tela, sem rota.
      'presence_alert:receive',
      'presence_time:decide',
      'presence_time:request',
      'recruitment:read',
      'recruitment:write',
      // Spec 081 (T064) — Master-only, sem tela (consumida só pela rota de atividade e pela Maria).
      'recruitment_activity_per_person:read',
      'staff_directory:read',
      'talentum:write',
      'test_fixtures:execute',
      'upload:read',
      'upload:write',
      'user_management:write',
      'vacancy:delete',
      'vacancy:write',
      'worker:delete',
      'worker:disable',
      'worker:write',
      // Spec 078 (M2) — célula do AGENTE (grupo `AGENT`), sem tela (ver `handover:create` acima).
      'worker_application:create',
      'worker_document:write',
    ]);
  });
});

describe('SCREEN_REGISTRY — rotas', () => {
  it('🔴 toda rota do registro existe em App.tsx (tela fantasma = bloco morto no painel)', () => {
    const faltando = SCREEN_REGISTRY.filter((s) => {
      const sub = s.route.replace(/^\/admin\/?/, '');
      // `/admin` (índice) só redireciona; Usuários tem rota própria `users` (cai no caso geral).
      return !new RegExp(`path="${sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).test(APP_TSX);
    }).map((s) => s.route);
    expect(faltando).toEqual([]);
  });
});

describe('screensByCell / containersOfTab / screenById', () => {
  it('containersOfTab: tela sem containers e container sem abas (tela sem abas) devolvem vazio, sem lançar', () => {
    expect(containersOfTab({ id: 'x.semContainers', route: '/admin/x', cells: ['x:read'] }, 'qualquer')).toEqual([]);
    expect(containersOfTab({ id: 'x.semAbas', route: '/admin/x', containers: [{ id: 'c', resource: 'x', cells: ['x:read'] }] }, 'qualquer')).toEqual([]);
  });

  it('célula compartilhada aparece em TODAS as telas que a consomem — é uma só', () => {
    const telas = todasAsCelulas().get('patient:read') ?? [];
    expect(telas).toEqual(expect.arrayContaining(['dashboard', 'patients.list', 'patients.kanban', 'patients.detail', 'patients.chatRoles']));
    expect(todasAsCelulas().get('patient_address:read')).toEqual(['patients.detail', 'map']);
    // D286 fase 2: o endereço do prestador é UMA célula — card da ficha e aba Prestadores do mapa
    expect(todasAsCelulas().get('worker_address:read')).toEqual(['map', 'workers.detail']);
  });

  it('as abas do detalhe do paciente: cada uma sabe os seus containers; Matching saiu (05/09), Encuadre saiu de novo (05/10, 041 R3)', () => {
    const s = screenById('patients.detail');
    expect(containersOfTab(s, 'clinicalData').map((c) => c.resource)).toEqual(['patient_clinical', 'patient_care_team', 'patient_therapeutic_project']);
    expect(containersOfTab(s, 'supportNetwork').map((c) => c.resource)).toEqual(['patient_family', 'patient_chat']);
    // D293: o valor-hora é container próprio (célula de DADO), na mesma aba do serviço.
    // Spec 047 (F1, A1): a aba Vacante saiu; o container `vacancy` (célula `vacancy:read`) desceu para Serviço Contratado.
    expect(containersOfTab(s, 'contractedService').map((c) => c.resource)).toEqual(['patient_coverage', 'patient_address', 'patient_services', 'patient_contract_value', 'vacancy']);
    // Spec 049 (F7): a aba Admissão vem logo depois de Documentos, com container próprio e 5 células (4 da 049 + o ensaio pago da 050).
    // Spec 049 (F7) + cadeia do itinerário (D442) — sync main→stage 16/10, decisão C2: 7 abas, sem 'vacancies'.
    expect(s.tabs).toEqual(['clinicalData', 'supportNetwork', 'documents', 'admission', 'contractedService', 'itinerary', 'dailyReports', 'history']);
    expect(containersOfTab(s, 'admission').map((c) => c.resource)).toEqual(['patient_admission']);
    expect(s.containers?.find((c) => c.id === 'admission')?.cells).toEqual(['patient_admission:read', 'patient_admission:create', 'patient_admission:update', 'patient_admission:resend_message', 'patient_admission:release_paid_rehearsal', 'patient_admission:retry_summary']);
    expect(screenById('account.tactiq').cells).toEqual(['own_tactiq_link:read', 'own_tactiq_link:create']);
    expect(s.tabs).not.toContain('vacancies');
    expect(containersOfTab(s, 'vacancies' as never)).toEqual([]);
    expect(s.containers?.find((c) => c.resource === 'vacancy')?.cells).toEqual(['vacancy:read']);
    expect(containersOfTab(s, 'encuadre')).toEqual([]);
    expect(containersOfTab(s, 'itinerary').map((c) => c.resource)).toEqual(['patient_services', 'patient_itinerary']);
    expect(containersOfTab(s, 'history').map((c) => c.resource)).toEqual(['patient']);
    // Spec 092 (T501): a aba Informes diarios — estrutura e texto são células distintas (o servidor redige o texto sem a segunda).
    expect(containersOfTab(s, 'dailyReports').map((c) => c.resource)).toEqual(['daily_report', 'daily_report_narrative']);
    // 02/10 (spec 031): a aba Documentos vem logo depois da Rede de apoio, com as 4 células do recurso.
    expect(containersOfTab(s, 'documents').map((c) => c.resource)).toEqual(['patient_document']);
    expect(s.containers?.find((c) => c.id === 'documents')?.cells).toEqual([
      'patient_document:read', 'patient_document:create', 'patient_document:update', 'patient_document:delete',
    ]);
    // o operacional (cabeçalho + histórico) é UMA linha: nada de célula solta no nível da tela
    expect(s.cells).toBeUndefined();
  });

  it('D286 fase 2 — prestador: dossiê e contato sem aba (cabeçalho); documentos/encuadres por aba; placeholders sem container', () => {
    const s = screenById('workers.detail');
    expect(s.tabs).toEqual(['encuadres', 'documents', 'availability', 'financial', 'history']);
    expect(containersOfTab(s, 'documents').map((c) => c.resource)).toEqual(['worker_document']);
    expect(containersOfTab(s, 'encuadres').map((c) => c.resource)).toEqual(['match']);
    expect(containersOfTab(s, 'availability').map((c) => c.resource)).toEqual(['worker']);
    expect(containersOfTab(s, 'financial')).toEqual([]);
    expect(s.containers?.map((c) => c.resource)).toEqual(['worker', 'worker_contact', 'worker_pii', 'worker_address', 'worker_document', 'match', 'worker_device']);
  });

  it('D286 fase 2 — vaga: o card Paciente é célula do PACIENTE (patient_identity); Links é a vaga', () => {
    const s = screenById('vacancies.detail');
    expect(s.containers?.find((c) => c.id === 'patient')?.resource).toBe('patient_identity');
    expect(containersOfTab(s, 'links').map((c) => c.resource)).toEqual(['vacancy']);
    expect(containersOfTab(s, 'notes').map((c) => c.resource)).toEqual(['vacancy']);
    expect(containersOfTab(s, 'encuadres').map((c) => c.resource)).toEqual(['funnel', 'match', 'messaging', 'prescreening_answers']);
    expect(containersOfTab(s, 'talentum').map((c) => c.resource)).toEqual(['prescreening', 'talentum']);
    // patient_identity:read é UMA célula: ficha do paciente, lista, kanban, vaga
    expect(todasAsCelulas().get('patient_identity:read')).toEqual(expect.arrayContaining(['patients.detail', 'vacancies.detail']));
  });

  it('D286 fase 2 — mapa: uma aba por titular, cada uma com a célula de endereço dele', () => {
    const s = screenById('map');
    expect(containersOfTab(s, 'workers').map((c) => c.resource)).toEqual(['worker_address']);
    expect(containersOfTab(s, 'patients').map((c) => c.resource)).toEqual(['patient_address']);
  });

  it('D286 — Gestión a la Vista: abrir a tela é dashboard:read; cada BLOCO tem a sua célula', () => {
    const s = screenById('dashboard');
    expect(s.cells).toEqual(['dashboard:read']);
    expect(s.containers?.map((c) => [c.id, c.resource])).toEqual([
      ['numbers', 'dashboard_numbers'], ['team', 'dashboard_team'], ['priorities', 'dashboard_priorities'],
      ['registrations', 'dashboard_registrations'], ['funnel', 'dashboard_funnel'], ['zones', 'dashboard_zones'], ['patients', 'patient'],
    ]);
  });

  it('cellsOfScreen — as próprias mais as de todos os containers, na ordem do registro', () => {
    expect(cellsOfScreen(screenById('patients.list'))).toEqual(['patient:read', 'patient:create', 'patient:update', 'patient:delete', 'patient_identity:read', 'patient_clinical:read']);
    expect(cellsOfScreen(screenById('map'))).toEqual(['worker_address:read', 'patient_address:read']);
    expect(cellsOfScreen(screenById('dashboard'))).toEqual([
      'dashboard:read', 'dashboard_numbers:read', 'dashboard_team:read', 'dashboard_priorities:read',
      'dashboard_registrations:read', 'dashboard_funnel:read', 'dashboard_zones:read', 'patient:read',
    ]);
  });

  it('screenByRoute — rota exata (o href do item de menu); rota que nenhuma tela declara é undefined', () => {
    expect(screenByRoute('/admin/patients')?.id).toBe('patients.list');
    expect(screenByRoute('/admin/users')?.id).toBe('users');
    expect(screenByRoute('/admin')).toBeUndefined();
    expect(screenByRoute('/admin/mapa')?.id).toBe('map');
    expect(screenByRoute('/admin/rota-inexistente')).toBeUndefined();
    expect(screenByRoute('/admin/patients/', [])).toBeUndefined();
    expect(screenByRoute(undefined)).toBeUndefined();
  });

  it('spec 133: the shift change requests screen opens with the itinerary cell, which it shares with the patient detail', () => {
    expect(screenByRoute('/admin/turnos/pedidos')).toEqual({ id: 'shiftChangeRequests', route: '/admin/turnos/pedidos', cells: ['patient_itinerary:update'] });
    expect(todasAsCelulas().get('patient_itinerary:update')).toEqual(['patients.detail', 'shiftChangeRequests']);
  });

  it('spec 134: the chat inbox opens with the chat cell', () => {
    expect(screenByRoute('/admin/chat')).toEqual({ id: 'chat', route: '/admin/chat', cells: ['patient_chat:join'] });
    expect(todasAsCelulas().get('patient_chat:join')).toEqual(['chat']);
  });

  it('tela desconhecida é erro, não undefined silencioso', () => {
    expect(() => screenById('nao.existe')).toThrow(/desconhecida/);
  });
});

describe('SCREEN_REGISTRY — lista global de enquadres (spec 076)', () => {
  it('a tela `enquadres` abre com as duas células (`openWith: all`), está em /admin/enquadres e a rota existe no App.tsx', () => {
    const t = screenById('enquadres');
    expect(t.route).toBe('/admin/enquadres');
    expect(t.cells).toEqual(['enquadre_event:read', 'vacancy:read']);
    expect(t.openWith).toBe('all');
    expect(APP_TSX).toMatch(/path="enquadres"/);
  });

  it('só a tela de enquadres usa `openWith` (o OU das demais não muda)', () => {
    expect(SCREEN_REGISTRY.filter((s) => s.openWith !== undefined).map((s) => s.id)).toEqual(['enquadres']);
  });
});
