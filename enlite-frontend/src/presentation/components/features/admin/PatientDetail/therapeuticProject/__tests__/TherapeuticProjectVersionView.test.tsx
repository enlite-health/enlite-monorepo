/**
 * TherapeuticProjectVersionView — UMA versão em leitura (spec 017 F4).
 *
 * O que estes testes seguram:
 *  · lex C7 — texto clínico e CID chegam `null` com `redacted.clinical` quando falta
 *    `patient_clinical:read`. A tela mostra o RÓTULO de redigido (`tpv-*-redacted`), nunca vazio:
 *    campo em branco leria como "não tem dado", e é "você não pode ver".
 *  · D113 — `null` (não decidido/redigido) ≠ `[]` (tem a célula, lista vazia → `—`).
 *  · lex C6 — o texto clínico renderizado carrega `data-clarity-mask` (o Clarity está vivo em PRD).
 */
import { CONTRACT_058_DEFAULTS } from '@domain/entities/__tests__/fixtures/contractedService058';
import { describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';
import type { PatientContractedServiceDetail } from '@domain/entities/PatientDetail';
import type { TherapeuticProjectVersion } from '@domain/entities/TherapeuticProject';
import { patientDetailFixture } from '../../__tests__/patientDetailFixture';

// ── i18n mock (molde `PatientDetailCards.gate.test.tsx`) ─────────────────────

const translations = ptBR as Record<string, any>;

function t(key: string, optsOrDefault?: any): string {
  const parts = key.split('.');
  let current: any = translations;
  for (const part of parts) current = current?.[part];
  if (typeof current === 'string') {
    if (typeof optsOrDefault === 'object' && optsOrDefault !== null) {
      return current.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => optsOrDefault[k] ?? _);
    }
    return current;
  }
  if (typeof optsOrDefault === 'string') return optsOrDefault;
  return key;
}

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t, i18n: { language: 'pt-BR' } }) }));

import { TherapeuticProjectVersionView } from '../TherapeuticProjectVersionView';

// ── Insumos ──────────────────────────────────────────────────────────────────

const SERVICO: PatientContractedServiceDetail = {
  id: 'svc-1',
  patientId: patientDetailFixture.id,
  serviceCode: 'AT',
  professionalProfile: null,
  providersNeeded: 1,
  authorization: null,
  scheduleHours: 20,
  careLocation: 'HOME',
  ...CONTRACT_058_DEFAULTS,
  startDate: null,
  supervisionFrequency: null,
  guardShift: null,
  providerAgeBand: null, requiredProfessions: null, requiredSex: null, requiredExperience: null, workerAttributes: null, workSchedule: null, paymentDay: null, dailyObs: null,
  addressId: null,
  liveVacancy: null, liveVacancyRedacted: false,
  schedule: null,
  active: true,
  endedAt: null,
  country: 'AR',
  deviceTypes: [],
  providers: [],
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
};

const VERSAO: TherapeuticProjectVersion = {
  id: 'v1',
  patientId: patientDetailFixture.id,
  major: 1,
  minor: 0,
  version: 'V.1.0',
  editedFromVersionId: null,
  contractedServiceId: 'svc-1',
  contractedServiceCode: 'CAREGIVER',
  modality: 'IN_PERSON',
  diagnoses: [
    { uri: 'urn:icd:1', title: 'Trastorno del espectro autista' },
    { uri: 'urn:icd:2', title: 'TDAH' },
  ],
  clinicalContext: 'Contexto clínico sintético da massa de teste.',
  generalObjective: 'Objetivo geral sintético.',
  specificObjectives: [
    { id: 'so1', label: 'Objetivo 1' },
    { id: 'so2', label: 'Objetivo 2' },
    { id: 'so3', label: 'Objetivo 3' },
    { id: 'so4', label: 'Objetivo 4' },
  ],
  activities: [
    { id: 'ac1', label: 'Atividade 1' },
    { id: 'ac2', label: 'Atividade 2' },
    { id: 'ac3', label: 'Atividade 3' },
    { id: 'ac4', label: 'Atividade 4' },
  ],
  pathologyTypes: [{ id: 'pt1', label: 'Neurológica' }, { id: 'pt2', label: 'Psiquiátrica' }],
  objectivesLayout: 'flat',
  diagnosisPlans: null,
  startDate: '2026-09-01',
  endDate: '2026-12-01',
  annulledAt: null,
  annulledByName: null,
  annulReason: null,
  createdByName: 'Ana Fixture',
  createdAt: '2026-09-01T10:00:00Z',
  country: 'AR',
  contactRefs: [],
  careTeamIds: [],
  contacts: [],
  contactStatus: [],
};

const montar = (over: Partial<TherapeuticProjectVersion> = {}, props: { services?: PatientContractedServiceDetail[]; compact?: boolean } = {}) =>
  render(
    <TherapeuticProjectVersionView
      version={{ ...VERSAO, ...over }}
      services={props.services ?? [SERVICO]}
      {...(props.compact === undefined ? {} : { compact: props.compact })}
    />,
  );

const REDIGIDO = ptBR.admin.patients.detail.therapeuticProjectCard.redacted;

// ── Completo × compacto ──────────────────────────────────────────────────────

describe('modo completo (drawer) × compacto (card)', () => {
  it('completo (default): TODOS os itens das listas e texto clínico sem `line-clamp`', () => {
    montar();

    expect(screen.getByTestId('therapeutic-project-version-view').getAttribute('data-version')).toBe('V.1.0');
    expect(screen.getByTestId('tpv-specific').querySelectorAll('li')).toHaveLength(4);
    expect(screen.getByTestId('tpv-activities').querySelectorAll('li')).toHaveLength(4);
    expect(screen.getByTestId('tpv-clinical-text').className).not.toContain('line-clamp-3');
  });

  it('compacto (card): só os 3 primeiros de cada lista e texto clínico com `line-clamp-3`', () => {
    montar({}, { compact: true });

    expect(screen.getByTestId('tpv-specific').querySelectorAll('li')).toHaveLength(3);
    expect(screen.getByTestId('tpv-activities').querySelectorAll('li')).toHaveLength(3);
    expect(screen.getByTestId('tpv-clinical-text').className).toContain('line-clamp-3');
    expect(screen.getByTestId('tpv-objective-text').className).toContain('line-clamp-3');
  });

  it('lex C6: o texto clínico renderizado carrega `data-clarity-mask`', () => {
    montar();

    expect(screen.getByTestId('tpv-clinical-text').getAttribute('data-clarity-mask')).toBe('True');
    expect(screen.getByTestId('tpv-objective-text').getAttribute('data-clarity-mask')).toBe('True');
  });

  it('mostra CID, serviço, patologias e prazos em es-AR (`dd/mm/aaaa`)', () => {
    montar();

    expect(screen.getByTestId('tpv-cid').querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByText('Trastorno del espectro autista')).toBeInTheDocument();
    expect(screen.getByTestId('tpv-service')).toHaveTextContent('Acompanhante Terapêutico');
    expect(screen.getByTestId('tpv-modality')).toHaveTextContent(ptBR.admin.patients.detail.therapeuticProjectCard.modalityOptions.IN_PERSON);
    // DEC-09: o tipo de patologia (capítulo CID-11 derivado) é máscara para o Ana Care — NÃO aparece na tela, só no PDF.
    expect(screen.queryByTestId('tpv-pathology')).not.toBeInTheDocument();
    expect(screen.queryByText(/Neurológica/)).not.toBeInTheDocument();
    expect(screen.getByTestId('tpv-deadlines')).toHaveTextContent('01/09/2026 - 01/12/2026');
  });
});

// ── Redigido (lex C7) ────────────────────────────────────────────────────────

describe('🔒 lex C7 — versão redigida mostra o RÓTULO, nunca vazio', () => {
  it('D301 — versão anterior à 417 (`modality: null`) mostra "—" na modalidade', () => {
    render(<TherapeuticProjectVersionView version={{ ...VERSAO, modality: null }} services={[SERVICO]} />);
    expect(screen.getByTestId('tpv-modality')).toHaveTextContent('—');
  });

  it('`redacted.clinical` → CID, contexto e objetivo viram o rótulo de redigido', () => {
    montar({ redacted: { clinical: true }, diagnoses: null, clinicalContext: null, generalObjective: null });

    expect(screen.getByTestId('tpv-clinical-text-redacted')).toHaveTextContent(REDIGIDO);
    expect(screen.getByTestId('tpv-objective-text-redacted')).toHaveTextContent(REDIGIDO);
    expect(screen.getByTestId('tpv-cid')).toHaveTextContent(REDIGIDO);
    // o texto clínico NÃO chega ao DOM em nenhuma forma
    expect(screen.queryByTestId('tpv-clinical-text')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tpv-objective-text')).not.toBeInTheDocument();
  });

  it('🔴 `redacted.clinical` com texto presente no objeto: a tela AINDA redige (a flag manda)', () => {
    montar({ redacted: { clinical: true } });

    expect(screen.getByTestId('tpv-clinical-text-redacted')).toBeInTheDocument();
    expect(screen.queryByText('Contexto clínico sintético da massa de teste.')).not.toBeInTheDocument();
    expect(screen.getByTestId('tpv-cid')).toHaveTextContent(REDIGIDO);
    expect(screen.queryByText('TDAH')).not.toBeInTheDocument();
  });

  it('`null` SEM a flag (texto/CID não decididos) também mostra o rótulo', () => {
    montar({ diagnoses: null, clinicalContext: null, generalObjective: null });

    expect(screen.getByTestId('tpv-cid')).toHaveTextContent(REDIGIDO);
    expect(screen.getByTestId('tpv-clinical-text-redacted')).toBeInTheDocument();
    expect(screen.getByTestId('tpv-objective-text-redacted')).toBeInTheDocument();
  });
});

// ── D113: `[]` não é `null` ──────────────────────────────────────────────────

describe('🔒 D113 — lista VAZIA mostra `—` (não é o rótulo de redigido)', () => {
  it('CID `[]`, objetivos `[]` e atividades `[]` viram `—`', () => {
    montar({ diagnoses: [], specificObjectives: [], activities: [], pathologyTypes: [] });

    expect(screen.getByTestId('tpv-cid')).toHaveTextContent('—');
    expect(screen.getByTestId('tpv-cid')).not.toHaveTextContent(REDIGIDO);
    expect(screen.getByTestId('tpv-specific')).toHaveTextContent('—');
    expect(screen.getByTestId('tpv-activities')).toHaveTextContent('—');
    expect(screen.getByTestId('tpv-specific').querySelectorAll('li')).toHaveLength(0);
  });
});

// ── Serviço e anulação ───────────────────────────────────────────────────────

describe('serviço desconhecido e versão anulada', () => {
  it('serviço da versão fora da lista da ficha → rótulo "não encontrado", sem quebrar', () => {
    montar({ contractedServiceId: 'svc-fantasma' });

    expect(screen.getByTestId('tpv-service')).toHaveTextContent(ptBR.admin.patients.detail.therapeuticProjectCard.serviceUnknown);
  });

  it('D113 — serviços REDIGIDOS (sem patient_services:read, lista chega []): o rótulo é "sem permissão", nunca "não encontrado"', () => {
    render(<TherapeuticProjectVersionView version={VERSAO} services={[]} servicesRedacted />);
    expect(screen.getByTestId('tpv-service')).toHaveTextContent(ptBR.admin.patients.detail.therapeuticProjectCard.redacted);
    expect(screen.getByTestId('tpv-service')).not.toHaveTextContent(ptBR.admin.patients.detail.therapeuticProjectCard.serviceUnknown);
  });

  it('lista de serviços VAZIA na ficha → mesmo rótulo', () => {
    montar({}, { services: [] });

    expect(screen.getByTestId('tpv-service')).toHaveTextContent(ptBR.admin.patients.detail.therapeuticProjectCard.serviceUnknown);
  });

  it('versão viva NÃO tem a linha de anulação', () => {
    montar();

    expect(screen.queryByTestId('tpv-annulled')).not.toBeInTheDocument();
  });

  it('versão anulada COM motivo: data em es-AR + motivo', () => {
    montar({ annulledAt: '2026-10-15', annulReason: 'Erro de digitação' });

    expect(screen.getByTestId('tpv-annulled')).toHaveTextContent('15/10/2026 · Erro de digitação');
  });

  it('versão anulada SEM motivo: só a data, sem o separador pendurado', () => {
    montar({ annulledAt: '2026-10-15', annulReason: null });

    expect(screen.getByTestId('tpv-annulled')).toHaveTextContent('15/10/2026');
    expect(screen.getByTestId('tpv-annulled')).not.toHaveTextContent('·');
  });
});

// ── Contatos resolvidos (PR-7, lex #7 C5) — só no drawer completo, não no card compacto ────

describe('contatos resolvidos (task 7.7)', () => {
  it('compact (topo do card): a linha de contatos NÃO aparece', () => {
    montar({ contacts: [{ kind: 'RESPONSIBLE', id: 'r1', name: 'Marta', phone: '111' }] }, { compact: true });

    expect(screen.queryByTestId('tpv-contacts')).not.toBeInTheDocument();
  });

  it('sem contato nenhum: "—"', () => {
    montar({ contacts: [] });

    expect(screen.getByTestId('tpv-contacts')).toHaveTextContent('—');
  });

  it('contato RESOLVIDO: mostra o nome', () => {
    montar({ contacts: [{ kind: 'RESPONSIBLE', id: 'r1', name: 'Marta Gómez', phone: '111', relation: 'MOTHER' }] });

    expect(screen.getByTestId('tpv-contacts')).toHaveTextContent('Marta Gómez');
  });

  it('contato INATIVO: rótulo "dado de baja", NUNCA o nome/telefone (lex #7 C5)', () => {
    montar({ contacts: [{ kind: 'EXTERNAL', id: 'e1', inactive: true }] });

    expect(screen.getByTestId('tpv-contacts')).toHaveTextContent(ptBR.admin.patients.detail.therapeuticProjectCard.contactInactive);
  });

  it('contato REDIGIDO (sem célula de origem): rótulo genérico de redigido', () => {
    montar({ contacts: [{ kind: 'COVERAGE', id: 'c1', redacted: true }] });

    expect(screen.getByTestId('tpv-contacts')).toHaveTextContent(ptBR.admin.patients.detail.therapeuticProjectCard.redacted);
  });

  it('a lista carrega `data-clarity-mask` (nome de contato é dado pessoal, Clarity vivo em PRD)', () => {
    montar({ contacts: [{ kind: 'RESPONSIBLE', id: 'r1', name: 'Marta', phone: '111' }] });

    expect(screen.getByTestId('tpv-contacts').querySelector('[data-clarity-mask="True"]')).toBeInTheDocument();
  });

  it('mistura de estados: cada contato mostra o rótulo certo, sem vazar o de outro', () => {
    montar({
      contacts: [
        { kind: 'RESPONSIBLE', id: 'r1', name: 'Marta Gómez', phone: '111' },
        { kind: 'EXTERNAL', id: 'e1', inactive: true },
        { kind: 'COVERAGE', id: 'c1', redacted: true },
      ],
    });

    const texto = screen.getByTestId('tpv-contacts').textContent ?? '';
    expect(texto).toContain('Marta Gómez');
    expect(texto).toContain(ptBR.admin.patients.detail.therapeuticProjectCard.contactInactive);
    expect(texto).toContain(ptBR.admin.patients.detail.therapeuticProjectCard.redacted);
  });
});

// ── Segmento (Ana Care) — spec 030, FR-008 ───────────────────────────────────

describe('linha "Segmento (Ana Care)" (spec 030)', () => {
  const ROTULO = ptBR.admin.patients.detail.therapeuticProjectCard.segment;

  it('mostra o rótulo do segmento congelado na versão, logo abaixo da linha do CID', () => {
    montar({ segment: { id: 'seg-1', label: 'Segmento sintético X' } });

    const linha = screen.getByTestId('tpv-segment');
    expect(linha).toHaveTextContent(ROTULO);
    expect(linha).toHaveTextContent('Segmento sintético X');
    expect(screen.getByTestId('tpv-cid').nextElementSibling).toBe(linha);
  });

  it('`redacted.clinical` (segmento `null` por redação): rótulo de redigido, nunca "—" nem o segmento', () => {
    montar({ redacted: { clinical: true }, segment: null });

    expect(screen.getByTestId('tpv-segment')).toHaveTextContent(REDIGIDO);
    expect(screen.getByTestId('tpv-segment')).not.toHaveTextContent('—');
  });

  it('versão anterior à 496 (`segment: null` SEM marcador): "—"', () => {
    montar({ segment: null });

    expect(screen.getByTestId('tpv-segment')).toHaveTextContent('—');
    expect(screen.getByTestId('tpv-segment')).not.toHaveTextContent(REDIGIDO);
  });

  it('C8: `data-clarity-mask` em [data-testid=tpv-segment]', () => {
    montar({ segment: { id: 'seg-1', label: 'Segmento sintético X' } });

    expect(document.querySelector('[data-testid="tpv-segment"]')?.getAttribute('data-clarity-mask')).toBe('True');
  });
});

// ── spec 048: o estado explícito no lugar da lista vazia ─────────────────────

describe('spec 048 — "Todavía no hay registro — vence el DD/MM" / "No necesita" na leitura', () => {
  const tf = ptBR.admin.patients.detail.therapeuticProjectForm as unknown as Record<string, string>;

  it('PENDING mostra o rótulo e o vencimento real; NOT_NEEDED mostra "No necesita"; cada um sob o nome do SEU campo', () => {
    montar({
      contactStatus: [
        { kind: 'RESPONSIBLE', status: 'PENDING', pendingSince: '2026-10-08T12:00:00.000Z', deadlineDate: '2026-10-23' },
        { kind: 'COVERAGE', status: 'NOT_NEEDED', pendingSince: null, deadlineDate: null },
      ],
    });
    expect(screen.getByTestId('tpv-contact-status-RESPONSIBLE')).toHaveTextContent(`${tf.responsibles}: ${tf.contactPending} — vence em 23/10`);
    expect(screen.getByTestId('tpv-contact-status-COVERAGE')).toHaveTextContent(`${tf.coverageContacts}: ${tf.contactNotNeeded}`);
    // sem contatos e COM estado: o "—" da lista vazia não aparece
    expect(within(screen.getByTestId('tpv-contacts')).queryByText('—')).toBeNull();
  });

  it('sem estado e sem contatos continua "—"; resposta antiga sem a chave não quebra', () => {
    montar({ contactStatus: [] });
    expect(screen.getByTestId('tpv-contacts')).toHaveTextContent('—');
    document.body.innerHTML = '';
    montar({ contactStatus: undefined as never });
    expect(screen.queryByTestId('tpv-contact-status')).not.toBeInTheDocument();
  });

  it('no modo compacto (card) o bloco de contatos nem existe', () => {
    montar({ contactStatus: [{ kind: 'CARE_TEAM', status: 'NOT_NEEDED', pendingSince: null, deadlineDate: null }] }, { compact: true });
    expect(screen.queryByTestId('tpv-contact-status')).not.toBeInTheDocument();
  });
});

describe('atividades A–Z na exibição (spec 060)', () => {
  const DESORDENADAS = [
    { id: 'ac1', label: 'Zeta actividad' },
    { id: 'ac2', label: 'Árbol actividad' },
    { id: 'ac3', label: 'Mesa actividad' },
    { id: 'ac4', label: 'Abeja actividad' },
  ];
  const lis = () => Array.from(screen.getByTestId('tpv-activities').querySelectorAll('li')).map((li) => li.textContent);

  it('completo: A–Z; compacto: as 3 primeiras do ORDENADO (ordena antes do corte)', () => {
    const { unmount } = montar({ activities: DESORDENADAS });
    expect(lis()).toEqual(['Abeja actividad', 'Árbol actividad', 'Mesa actividad', 'Zeta actividad']);
    unmount();
    montar({ activities: DESORDENADAS }, { compact: true });
    expect(lis()).toEqual(['Abeja actividad', 'Árbol actividad', 'Mesa actividad']);
  });
});

describe('título + descrição do catálogo congelados na versão (spec 061)', () => {
  it('mostra a descrição sob o título de objetivo e de atividade; item sem descrição não renderiza o nó', () => {
    montar({
      specificObjectives: [
        { id: 'o1', label: 'TITULO-SINTETICO-OBJ', description: 'DESCRIPCION-SINTETICA-OBJ' },
        { id: 'o2', label: 'TITULO-SINTETICO-OBJ-2' },
      ],
      activities: [
        { id: 'a1', label: 'TITULO-SINTETICO-ACT', description: 'DESCRIPCION-SINTETICA-ACT' },
        { id: 'a2', label: 'Otra actividad', description: null },
      ],
    });
    expect(screen.getByTestId('tpv-specific-description-o1')).toHaveTextContent('DESCRIPCION-SINTETICA-OBJ');
    expect(screen.getByTestId('tpv-activities-description-a1')).toHaveTextContent('DESCRIPCION-SINTETICA-ACT');
    // Contraste AAA (#374151 = 10,3:1 sobre branco): o `muted` é gray-700 translúcido (~2:1).
    for (const id of ['tpv-specific-description-o1', 'tpv-activities-description-a1']) {
      expect(screen.getByTestId(id)).toHaveClass('text-[#374151]');
      expect(screen.getByTestId(id)).not.toHaveClass('text-gray-700');
    }
    expect(screen.queryByTestId('tpv-specific-description-o2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tpv-activities-description-a2')).not.toBeInTheDocument();
    // O título segue visível (a descrição é ACRÉSCIMO).
    expect(screen.getByTestId('tpv-specific')).toHaveTextContent('TITULO-SINTETICO-OBJ');
  });
});

// ── 091 (§9.9, DD-21, DD-22): visão `byDiagnosis` agrupada como o PDF ─────────────────────────

const PLANOS = [
  {
    diagnosisUri: 'urn:icd:1',
    categoryCode: 'AB12',
    objectives: [{ id: 'o-um', label: 'OBJETIVO-SINTETICO-UM', description: 'DESCRICAO-OBJ-UM' }],
    activities: [{ id: 'a-um', label: 'ATIVIDADE-SINTETICA-UM', description: 'DESCRICAO-ATIV-UM', suggestedFrequency: '2x por semana' }],
  },
  { diagnosisUri: 'urn:icd:2', categoryCode: 'ZZ99', objectives: [], activities: [] },
];

const POR_DIAGNOSTICO: Partial<TherapeuticProjectVersion> = {
  objectivesLayout: 'byDiagnosis',
  diagnosisPlans: PLANOS,
  // Lista plana derivada (DD-8): existe sempre, mas com blocos a tela mostra os blocos.
  specificObjectives: [{ id: 'plano-o', label: 'OBJ-PLANO-DERIVADO' }],
  activities: [{ id: 'plano-a', label: 'ATIV-PLANO-DERIVADA' }],
  segment: { id: 'seg-1', label: 'SEGMENTO-LEGADO' },
};

const diagnosticoLabel = ptBR.admin.patients.detail.diagnosisCard.title;
const semCatalogoEm = (data: string) => ptBR.therapeuticProjectForm.noCatalogAt.replace('{{date}}', data);

describe('091 — `byDiagnosis`: objetivos e atividades agrupados por diagnóstico', () => {
  it('um grupo por diagnóstico (título vindo de `diagnoses` pela URI), com título — descrição e a frequência da atividade', () => {
    montar(POR_DIAGNOSTICO);

    const objetivos = screen.getByTestId('tpv-specific-group-urn:icd:1');
    expect(objetivos).toHaveTextContent(`${diagnosticoLabel}: Trastorno del espectro autista`);
    expect(within(objetivos).getByTestId('tpv-specific-item-o-um')).toHaveTextContent('OBJETIVO-SINTETICO-UM — DESCRICAO-OBJ-UM');

    const atividades = screen.getByTestId('tpv-activities-group-urn:icd:1');
    expect(within(atividades).getByTestId('tpv-activities-item-a-um'))
      .toHaveTextContent(`ATIVIDADE-SINTETICA-UM — DESCRICAO-ATIV-UM · ${ptBR.therapeuticProjectForm.frequency.replace('{{value}}', '2x por semana')}`);
    expect(screen.getByTestId('tpv-specific-group-urn:icd:2')).toHaveTextContent(`${diagnosticoLabel}: TDAH`);
    // A lista plana derivada não é desenhada quando há blocos.
    expect(screen.queryByText('OBJ-PLANO-DERIVADO')).not.toBeInTheDocument();
    expect(screen.queryByText('ATIV-PLANO-DERIVADA')).not.toBeInTheDocument();
  });

  it('DD-22: bloco com `objectives: []` diz "sin catálogo … al <data da versão>" nas duas seções', () => {
    montar(POR_DIAGNOSTICO); // createdAt 2026-09-01T10:00Z

    expect(screen.getByTestId('tpv-specific-empty-urn:icd:2')).toHaveTextContent(semCatalogoEm('01/09/2026'));
    expect(screen.getByTestId('tpv-activities-empty-urn:icd:2')).toHaveTextContent(semCatalogoEm('01/09/2026'));
    expect(screen.queryByTestId('tpv-specific-empty-urn:icd:1')).not.toBeInTheDocument();
  });

  it('`byDiagnosis` NÃO mostra o campo Segmento, nem com `segment` no objeto', () => {
    montar(POR_DIAGNOSTICO);

    expect(screen.queryByTestId('tpv-segment')).not.toBeInTheDocument();
    expect(screen.queryByText('SEGMENTO-LEGADO')).not.toBeInTheDocument();
  });

  it('🔒 redigido (`redacted.clinical`): lista plana derivada, sem grupos nem diagnóstico', () => {
    montar({ ...POR_DIAGNOSTICO, diagnosisPlans: null, diagnoses: null, redacted: { clinical: true } });

    expect(screen.getByTestId('tpv-specific')).toHaveTextContent('OBJ-PLANO-DERIVADO');
    expect(screen.getByTestId('tpv-activities')).toHaveTextContent('ATIV-PLANO-DERIVADA');
    expect(screen.queryByTestId('tpv-specific-group-urn:icd:1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tpv-segment')).not.toBeInTheDocument();
  });

  it('DD-21: o formato vem SÓ de `objectivesLayout` — `flat` com `diagnosisPlans` preenchido segue plano, com Segmento', () => {
    montar({ ...POR_DIAGNOSTICO, objectivesLayout: 'flat' });

    expect(screen.getByTestId('tpv-specific')).toHaveTextContent('OBJ-PLANO-DERIVADO');
    expect(screen.queryByTestId('tpv-specific-group-urn:icd:1')).not.toBeInTheDocument();
    expect(screen.getByTestId('tpv-segment')).toHaveTextContent('SEGMENTO-LEGADO');
  });

  it('resumo compacto do card: lista plana derivada (até 3), também em `byDiagnosis`', () => {
    montar(POR_DIAGNOSTICO, { compact: true });

    expect(screen.getByTestId('tpv-specific')).toHaveTextContent('OBJ-PLANO-DERIVADO');
    expect(screen.queryByTestId('tpv-specific-group-urn:icd:1')).not.toBeInTheDocument();
  });
});


// ── F4A (D842) — lista de sinais da OM na leitura da versão ─────────────────

describe('lista de sinais da OM na leitura (D842)', () => {
  const OM = [
    { itemKind: 'objective' as const, itemId: 'so1', labels: ['Señal sintética QA 1', 'Señal sintética QA 2'] },
    { itemKind: 'activity' as const, itemId: 'ac2', labels: ['Señal sintética QA 3'] },
  ];

  it('lista os sinais por item (com o rótulo do item) e cada texto sob `data-clarity-mask`', () => {
    montar({ omSignals: OM });

    const bloco = screen.getByTestId('tpv-om-signals');
    expect(bloco).toHaveTextContent(ptBR.therapeuticProjectForm.omSignalsReadTitle);
    expect(within(screen.getByTestId('tpv-om-item-so1')).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Señal sintética QA 1', 'Señal sintética QA 2']);
    expect(screen.getByTestId('tpv-om-item-so1')).toHaveTextContent('Objetivo 1');
    expect(screen.getByTestId('tpv-om-item-ac2')).toHaveTextContent('Atividade 2');
    expect(bloco.querySelector('[data-clarity-mask="True"]')).not.toBeNull();
  });

  it('🔒 sem a célula clínica (`omSignals: null` + `redacted.clinical`) o bloco NÃO aparece e nenhum sinal vaza; `[]` e o card compacto também não desenham', () => {
    montar({ omSignals: null, redacted: { clinical: true } });
    expect(screen.queryByTestId('tpv-om-signals')).not.toBeInTheDocument();
    cleanup();
    montar({ omSignals: OM, redacted: { clinical: true } }); // defesa: mesmo que a lista viesse, redigido não desenha
    expect(screen.queryByText('Señal sintética QA 1')).not.toBeInTheDocument();
    cleanup();
    montar({ omSignals: [] });
    expect(screen.queryByTestId('tpv-om-signals')).not.toBeInTheDocument();
    cleanup();
    montar({ omSignals: OM }, { compact: true });
    expect(screen.queryByTestId('tpv-om-signals')).not.toBeInTheDocument();
  });
});
