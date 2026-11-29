/**
 * pti-lista-sinais.ts — gestos de HUMANO e leituras do banco do e2e da LISTA DE SINAIS da OM no editor do PTI (F4A, D842), compartilhados pelo spec.
 * Régua humana (memória `e2e-humano-nao-e-fill`): click + `keyboard.type`, valor lido da TELA; o banco só confirma depois.
 * Staff com o engine ABAC LIGADO: cada pessoa é um grupo com EXATAMENTE as células pedidas (`seedStaffInGroup` + `grantCell`).
 * Rótulos 100% sintéticos ("Señal de prueba A/B"): nenhum texto clínico real.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { runSQL } from './patient-detail-c-helper';
import { cleanupStaffAndGroup, grantCell, seedStaffInGroup, type MockUser } from './abac-stack-helper';
import type { Plano } from './pti-cascata-091';

/** Categoria REAL da planilha com 1 objetivo OM + 1 atividade OM (+ 4 objetivos de botões) no serviço AT (medido na F4A, Passo 0). */
export const CID_OM = '6A23';

/** Células do CTM que escreve o PTI com a lista; o catálogo entra porque o "Nuevo" lê a cascata. */
export const CELULAS_COMPLETAS: ReadonlyArray<readonly [string, string]> = [
  ['patient', 'read'],
  ['patient_therapeutic_project', 'read'], ['patient_therapeutic_project', 'create'], ['patient_therapeutic_project', 'update'],
  ['patient_clinical', 'read'], ['patient_clinical', 'create'], ['patient_clinical', 'update'],
  ['patient_services', 'read'],
  ['catalog_therapeutic_objectives', 'read'], ['catalog_therapeutic_activities', 'read'],
];
/** Quem tem o projeto e lê o clínico, mas NÃO tem `patient_clinical:create` (a recusa da alt 2). */
export const CELULAS_SEM_CLINICA_CREATE = CELULAS_COMPLETAS.filter(([r, a]) => !(r === 'patient_clinical' && a === 'create'));

export interface StaffSemeado { user: MockUser; groupId: string }

/** Cria o staff num grupo com exatamente `celulas` (país AR). Célula inexistente no catálogo FALHA alto (o `grantCell` do helper do ABAC). */
export function semearStaff(tag: string, celulas: ReadonlyArray<readonly [string, string]>): StaffSemeado {
  const stamp = Date.now();
  const user: MockUser = { uid: `e2e-pti4a-${tag}-${stamp}`, email: `e2e.pti4a.${tag}.${stamp}@enlite.health`, role: 'admin', country: 'AR' };
  const { groupId } = seedStaffInGroup({ uid: user.uid, email: user.email, groupName: `E2E PTI4A ${tag} ${stamp}`, country: 'AR' });
  for (const [recurso, acao] of celulas) grantCell(groupId, recurso, acao);
  return { user, groupId };
}

export function apagarStaff(s: StaffSemeado | undefined): void {
  if (s) cleanupStaffAndGroup(s.user.uid, s.groupId);
}

/** O objetivo OM da categoria para o serviço (ordem do vínculo) e a atividade OM dele — vêm do BANCO (quem lê é a cascata real). */
export function planoOm(servico: string, categoria: string = CID_OM): Plano {
  const um = (sql: string): { id: string; label: string } => {
    const [id, ...resto] = runSQL(sql).split('\n')[0].split('|');
    return { id, label: resto.join('|') };
  };
  const objetivo = um(
    `SELECT o.id || '|' || o.label FROM therapeutic_objective_icd_categories l JOIN therapeutic_specific_objectives o ON o.id = l.objective_id ` +
      `WHERE o.active AND o.service_code = '${servico}' AND o.daily_scale_code = 'OM' AND l.category_code = '${categoria}' ORDER BY l.sort_order NULLS LAST, lower(o.label) LIMIT 1`,
  );
  const atividade = um(
    `SELECT a.id || '|' || a.label FROM therapeutic_activity_icd_categories l JOIN therapeutic_activities a ON a.id = l.activity_id ` +
      `WHERE a.active AND a.objective_id = '${objetivo.id}' AND l.category_code = '${categoria}' ORDER BY l.sort_order NULLS LAST, lower(a.label) LIMIT 1`,
  );
  expect(objetivo.id, 'controle de não-vacuidade: o objetivo OM veio do banco').toMatch(/^[0-9a-f-]{36}$/);
  expect(atividade.id, 'controle de não-vacuidade: a atividade veio do banco').toMatch(/^[0-9a-f-]{36}$/);
  return { objetivo, atividade };
}

/** Prefixo dos `data-testid` do campo (o mesmo `domId` do componente: caractere fora de [A-Za-z0-9_-] vira `_`). */
export const omPrefixo = (itemKind: 'objective' | 'activity', uri: string, itemId: string): string =>
  [itemKind, uri, itemId].join('-').replace(/[^A-Za-z0-9_-]/g, '_');

/** Quantas versões o paciente tem e quantas linhas de lista (todas as suas versões) — o "nada gravado" das recusas. */
export function contagens(patientId: string): { versoes: number; linhasDeLista: number } {
  return {
    versoes: Number(runSQL(`SELECT count(*) FROM patient_therapeutic_projects WHERE patient_id = '${patientId}'`)),
    linhasDeLista: Number(runSQL(`SELECT count(*) FROM therapeutic_project_om_options o JOIN patient_therapeutic_projects v ON v.id = o.pti_version_id WHERE v.patient_id = '${patientId}'`)),
  };
}

/** Digitação HUMANA: clica o campo, confere o foco, digita e devolve o valor LIDO da tela (nunca `fill()`). */
export async function digitar(page: Page, campo: Locator, texto: string, { limpar = false }: { limpar?: boolean } = {}): Promise<string> {
  await campo.click();
  await expect(campo).toBeFocused();
  if (limpar) await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(texto);
  return campo.inputValue();
}

/** Adiciona uma linha à lista do item (clica "agregar") e digita o sinal nela; devolve o valor lido da tela. */
export async function adicionarSinal(page: Page, prefixo: string, indice: number, texto: string): Promise<string> {
  await page.getByTestId(`om-signal-add-${prefixo}`).click();
  const campo = page.getByTestId(`om-signal-${prefixo}-${indice}`);
  await expect(campo).toBeVisible();
  return digitar(page, campo, texto);
}
