/**
 * Spec 131 — helpers da régua visual. Massa 100% sintética ("W131 QA <estado>", ids fixos, sem Date.now() em texto).
 * Toda leitura/escrita no banco passa por `runSQL` (psql via E2E_PG_URL dentro do contêiner Playwright).
 */
import type { Locator, Page } from '@playwright/test';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { loginAsWorker } from '../helpers/worker-auth-helper';
import { loginComoStaffMock } from '../helpers/login-mock-staff';
import type { MockUser } from '../helpers/abac-stack-helper';

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

export interface Seed131 {
  workerId: string;
  authUid: string;
  email: string;
}

/**
 * 1 prestadora sintética INCOMPLETE_REGISTER por estado. `suffix` (0-9999) fixa id, auth_uid e e-mail: a mesma chamada
 * devolve sempre a mesma linha (apaga e recria), então 5 repetições dão o mesmo estado.
 */
export function seed131(estado: string, suffix: number): Seed131 {
  const n = String(suffix).padStart(4, '0');
  const workerId = `00000000-0000-4131-8000-00000000${n}`;
  const authUid = `w131-qa-${n}`;
  const email = `w131.qa.${n}@test.local`;
  cleanup131(workerId);
  runSQL(
    `INSERT INTO workers (id, auth_uid, email, status, country, profession, occupation, first_name_encrypted, last_name_encrypted, ` +
      `sex_encrypted, gender_encrypted, birth_date_encrypted, document_number_encrypted, document_type, languages_encrypted, ` +
      `years_experience, created_at, updated_at) VALUES ('${workerId}', '${authUid}', '${email}', 'INCOMPLETE_REGISTER', 'AR', 'AT', 'AT', ` +
      `'${b64('W131')}', '${b64(`QA ${estado}`)}', '${b64('F')}', '${b64('female')}', '${b64('1990-01-01')}', '${b64('12345678')}', 'DNI', ` +
      `'${b64('["ES"]')}', '3', NOW(), NOW())`,
  );
  // Documentos presentes: a entrada por "/" (spec 120) desvia para Documentos quando falta algum, e a régua precisa da home.
  runSQL(
    `INSERT INTO worker_documents (worker_id, resume_cv_url, identity_document_url, criminal_record_url, at_certificate_url, documents_status, ` +
      `created_at, updated_at) VALUES ('${workerId}', 'https://storage.example.com/cv.pdf', 'https://storage.example.com/id.pdf', ` +
      `'https://storage.example.com/cr.pdf', 'https://storage.example.com/at.pdf', 'submitted', NOW(), NOW())`,
  );
  return { workerId, authUid, email };
}

export function cleanup131(workerId: string): void {
  runSQL(`DELETE FROM worker_documents WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM workers WHERE id = '${workerId}'`);
}

/** Entra como a prestadora semeada (identidade mock; `/api/workers/me` vai ao backend real). */
export async function loginWorker131(page: Page, w: Seed131, lng: 'es' | 'pt-BR' = 'es'): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript((l) => window.localStorage.setItem('i18nextLng', l), lng);
  await loginAsWorker(page, w.authUid, w.email, { realMe: true });
}

/** Entra como staff do backoffice (mock de CI) em 1440×900. */
export async function loginStaff131(page: Page, u: MockUser, displayName = 'W131 QA staff'): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginComoStaffMock(page, u, displayName);
}

/**
 * Regiões instáveis a mascarar em `toHaveScreenshot({ mask })`. Cada máscara tem o seu motivo; sem motivo escrito, não entra.
 */
export function masks131(page: Page, extra: Locator[] = []): Locator[] {
  return [
    // per-screen masks (each caller states its own reason at the call site)
    ...extra,
    // mapa do Google: tiles e rótulos vêm da rede do Google e mudam sem que o app tenha mudado
    page.locator('.gm-style, [data-testid="jobs-radius-map"]'),
    // datas e horas: dependem do relógio de quem roda, não do estado da tela
    page.locator('time, [data-testid$="-date"], [data-testid$="-timestamp"]'),
    // avatares: imagem externa/gerada (iniciais, foto) que varia por conta
    page.locator('[data-testid*="avatar"], img[alt*="avatar" i]'),
    // ids seriais (caso, vaga, tentativa) criados pelo banco: o seed fixa o UUID da prestadora, não o serial dos satélites
    page.locator('[data-testid$="-id"], [data-testid*="case-number"]'),
  ];
}

/** Teto da soma das áreas mascaradas, em fração da janela (regra de T402–T407: máscara não pode esconder a tela). */
export const MASK_BUDGET_131 = 0.1;

/**
 * Mede a soma das áreas das máscaras de `masks131` (só as visíveis, recortadas à janela), imprime `MASK131 <id> area=<x>%`
 * e falha acima de 10%. Vai ANTES do `toHaveScreenshot`, com a tela já no estado a fotografar.
 */
export async function expectMaskBudget131(page: Page, id: string, extra: Locator[] = []): Promise<void> {
  const vp = page.viewportSize() ?? { width: 0, height: 0 };
  let area = 0;
  for (const loc of masks131(page, extra)) {
    for (const el of await loc.all()) {
      const b = await el.boundingBox();
      if (!b) continue;
      const w = Math.max(0, Math.min(b.x + b.width, vp.width) - Math.max(b.x, 0));
      const h = Math.max(0, Math.min(b.y + b.height, vp.height) - Math.max(b.y, 0));
      area += w * h;
    }
  }
  const ratio = area / (vp.width * vp.height);
  console.log(`MASK131 ${id} area=${(ratio * 100).toFixed(2)}%`);
  if (ratio > MASK_BUDGET_131) throw new Error(`MASK131 ${id}: máscaras cobrem ${(ratio * 100).toFixed(1)}% da tela (teto 10%)`);
}
