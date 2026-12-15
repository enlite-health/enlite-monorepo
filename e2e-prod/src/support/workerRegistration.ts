/**
 * workerRegistration.ts — helpers para COMPLETAR o cadastro de um worker de teste
 * até o status REGISTERED (usado pela FATIA 2 da jornada worker).
 *
 * Todos os corpos aqui são o MÍNIMO que satisfaz o gate de REGISTERED em prod,
 * ancorado no código real (ver report / worker-journey.regression.ts):
 *
 *  • Gate (trigger `fn_guard_registered_status`, migration 212): campos pessoais +
 *    worker_service_areas(address_line, radius_km) + ≥1 worker_availability +
 *    worker_documents. Para NÃO-AT (classe CUIDADOR) só exige 2 docs:
 *    identity_document + criminal_record. Por isso escolhemos profession='CAREGIVER'
 *    (valor não-AT válido pela constraint `valid_profession_values`, migration 064) —
 *    minimiza fixtures.
 *  • `sex` PRECISA normalizar para MALE/FEMALE (`normalizeSexValue`) senão
 *    sex_encrypted fica NULL e o gate barra — por isso 'Hombre' (→ MALE).
 *  • `phone` é OBRIGATÓRIO no gate; geramos um número AR único por run para não
 *    colidir com workers reais (colisão → 409 PHONE_NOT_AVAILABLE, falha limpa,
 *    zero efeito colateral).
 *  • O backend NÃO geocoda service-area: lat/lng são gravados como enviados; o gate
 *    só exige address_line + radius_km não-nulos.
 *
 * Upload de documento é fluxo de SIGNED URL (GCS), ancorado em
 * WorkerDocumentsMeController + GCSStorageService:
 *   1. POST /api/workers/me/documents/upload-url { docType, contentType } → { signedUrl, filePath }
 *   2. PUT <signedUrl> com os bytes e Content-Type IGUAL ao assinado (v4 amarra o content-type)
 *   3. POST /api/workers/me/documents/save { docType, filePath }
 * O save chama recalculateStatus — quando o último requisito é cumprido, o worker
 * transiciona para REGISTERED.
 */
import { expect, type APIRequestContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** e2e-prod/fixtures/ — resolvido a partir deste arquivo (src/support → ../../fixtures). */
const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures');

/**
 * Bytes de um documento fixture mínimo. O CONTEÚDO é irrelevante para o gate (que só
 * checa que a coluna da URL não é NULL) — o que importa é o Content-Type assinado no
 * upload. Usamos um PNG 1×1 real para ser um arquivo plausível.
 */
export function readTinyDocumentPng(): Buffer {
  return readFileSync(join(FIXTURES_DIR, 'tiny-document.png'));
}

/** Contador monotônico por processo — distingue chamadas sucessivas no MESMO worker. */
let mobileSeq = 0;

/**
 * Número de celular AR único por chamada, à prova de colisão sob `fullyParallel`.
 * `normalizePhoneAR` prepend '549' a 10 dígitos → '11' (CABA) + 8 dígitos = canônico
 * 549XXXXXXXXXX de 13 dígitos.
 *
 * Os 8 dígitos são compostos (não só `Date.now()`, que colide quando duas chamadas
 * caem no mesmo milissegundo em workers paralelos — causou 400 na jornada, ver diário):
 *   • `ww` = índice do worker paralelo do Playwright (TEST_PARALLEL_INDEX, 0-99) →
 *     DISTINTO entre workers rodando ao mesmo tempo, logo dois testes paralelos NUNCA
 *     geram o mesmo número.
 *   • `ss` = contador por-processo (0-99) → DISTINTO entre chamadas sucessivas no
 *     mesmo worker.
 *   • `rrrr` = 4 dígitos aleatórios → entropia ENTRE runs (evita colidir com worker
 *     real ou com um run anterior cujo teardown falhou).
 */
/**
 * 8 dígitos únicos por chamada, à prova de colisão sob paralelismo: `ww` (worker
 * paralelo) + `ss` (contador por-processo) + `rrrr` (aleatório). Base de qualquer
 * campo que precise ser único (telefone, documentNumber) — NÃO usar `Date.now()`
 * cru, que colide quando duas chamadas caem no mesmo milissegundo.
 */
function uniqueSuffix(): string {
  const ww = String(Number(process.env.TEST_PARALLEL_INDEX ?? 0) % 100).padStart(2, '0');
  const ss = String(mobileSeq++ % 100).padStart(2, '0');
  const rrrr = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
  return `${ww}${ss}${rrrr}`;
}

export function uniqueArMobile(): string {
  return `11${uniqueSuffix()}`;
}

/**
 * Corpo de PUT /api/workers/me/general-info (SavePersonalInfoUseCase). Todos os
 * campos exigidos pelo gate de REGISTERED. `phone` deve ser único por run.
 */
export function buildCaregiverGeneralInfo(phone: string): Record<string, unknown> {
  return {
    firstName: 'E2E',
    lastName: 'ProdWorker',
    sex: 'Hombre', // normaliza → MALE (obrigatório: sex_encrypted não-nulo)
    gender: 'Masculino',
    birthDate: '1990-01-01',
    documentType: 'DNI',
    documentNumber: `E2E-${uniqueSuffix()}`, // único por chamada (não Date.now() cru → colide no paralelo)
    phone,
    languages: ['Español'],
    profession: 'CAREGIVER', // não-AT → CUIDADOR → só 2 docs (constraint valid_profession_values)
    knowledgeLevel: 'INTERMEDIATE',
    titleCertificate: 'SI',
    yearsExperience: '5',
    experienceTypes: ['ELDERLY_CARE'],
    preferredTypes: ['ELDERLY_CARE'],
    preferredAgeRange: ['ADULT'],
    termsAccepted: true,
    privacyAccepted: true,
  };
}

/**
 * Semeia SÓ o telefone (PUT general-info parcial: os demais campos são COALESCE no backend).
 * Existe porque o telefone é só leitura na tela de cadastro; o primeiro registro (ficha sem
 * telefone) entra sem código. `phone` único por run (`uniqueArMobile`).
 */
export async function seedWorkerPhone(workerCtx: APIRequestContext, phone: string): Promise<void> {
  const res = await workerCtx.put('/api/workers/me/general-info', { data: { phone } });
  expect(res.status(), 'PUT general-info {phone} deve responder 200 (409 = telefone colidiu; rode de novo)').toBe(200);
}

/** Corpo de PUT /api/workers/me/service-area (address_line + radius_km são o gate). */
export function buildServiceArea(): Record<string, unknown> {
  return {
    address: 'Av. Corrientes 1234, CABA',
    serviceRadiusKm: 10,
    lat: -34.6037,
    lng: -58.3816,
    city: 'Buenos Aires',
  };
}

/**
 * Corpo de PUT /api/workers/me/availability. Um slot basta para o gate; respeita as
 * constraints (day_of_week 0-6, end_time > start_time).
 */
export function buildAvailability(): { availability: Record<string, unknown>[] } {
  return {
    availability: [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00', crossesMidnight: false }],
  };
}

/**
 * Completa o cadastro de um worker CAREGIVER (não-AT) até o gate de REGISTERED,
 * assumindo que o worker JÁ passou por signup + init + foi marcado is_test pelo admin.
 * Executa, em ordem, os 4 requisitos do gate (`fn_guard_registered_status`, mig 212):
 *   general-info → service-area → availability → 2 documentos (identity + criminal).
 * O 2º save de documento cumpre o gate e o `recalculateStatus` transiciona o worker
 * para REGISTERED. Assere cada passo (falha limpa e sem efeito colateral).
 *
 * Reusado pela FATIA 3 (postularse) — a FATIA 2 mantém sua versão inline (não é
 * alterada para não arriscar um teste verde). `phone` deve ser único por run
 * (`uniqueArMobile`); colisão → 409 PHONE_NOT_AVAILABLE, que a mensagem sinaliza.
 */
export async function completeCaregiverRegistration(
  workerCtx: APIRequestContext,
  phone: string,
): Promise<void> {
  const giRes = await workerCtx.put('/api/workers/me/general-info', {
    data: buildCaregiverGeneralInfo(phone),
  });
  expect(
    giRes.status(),
    'PUT general-info deve responder 200 (409 = telefone colidiu com worker real; rode de novo)',
  ).toBe(200);

  const saRes = await workerCtx.put('/api/workers/me/service-area', { data: buildServiceArea() });
  expect(saRes.status(), 'PUT service-area deve responder 200').toBe(200);

  const avRes = await workerCtx.put('/api/workers/me/availability', { data: buildAvailability() });
  expect(avRes.status(), 'PUT availability deve responder 200').toBe(200);

  const png = readTinyDocumentPng();
  await uploadWorkerDocument(workerCtx, 'identity_document', 'image/png', png);
  await uploadWorkerDocument(workerCtx, 'criminal_record', 'image/png', png);

  // Falha AQUI, com o motivo do banco, se o cadastro não fechou (ex.: `phone_unverified` = o test-flag não gravou a
  // dispensa de celular verificado), em vez de estourar adiante como "não pode postular".
  const meRes = await workerCtx.get('/api/workers/me');
  expect(meRes.status(), 'GET /api/workers/me deve responder 200').toBe(200);
  const me = (await meRes.json()) as { data: { status: string; missingFields: string[] | null } };
  expect(
    me.data.status,
    `cadastro completo deve terminar REGISTERED; missingFields=${JSON.stringify(me.data.missingFields)}`,
  ).toBe('REGISTERED');
}

interface UploadUrlBody {
  success: boolean;
  data: { signedUrl: string; filePath: string };
}

/**
 * Sobe um documento fixo do worker via o fluxo de signed URL (3 passos). Assere cada
 * passo. O PUT ao GCS usa o `fetch` global do Node (fora do Playwright) para manter a
 * signed URL efêmera fora do trace, espelhando a postura dos helpers de auth.
 *
 * @param docType  ex.: 'identity_document' | 'criminal_record' (ver VALID_DOC_TYPES no backend)
 * @param contentType  DEVE bater com o Content-Type do PUT (v4 amarra a assinatura)
 */
export async function uploadWorkerDocument(
  workerCtx: APIRequestContext,
  docType: string,
  contentType: string,
  bytes: Buffer,
): Promise<void> {
  const urlRes = await workerCtx.post('/api/workers/me/documents/upload-url', {
    data: { docType, contentType },
  });
  expect(urlRes.status(), `upload-url(${docType}) deve responder 200`).toBe(200);
  const urlBody = (await urlRes.json()) as UploadUrlBody;
  const { signedUrl, filePath } = urlBody.data;
  expect(signedUrl, `upload-url(${docType}) retorna signedUrl`).toBeTruthy();
  expect(filePath, `upload-url(${docType}) retorna filePath`).toBeTruthy();

  const put = await fetch(signedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: new Uint8Array(bytes),
  });
  if (!put.ok) {
    // Nunca logar a signed URL (efêmera, mas contém assinatura) — só o status.
    throw new Error(`[workerRegistration] PUT ao GCS falhou para ${docType}: HTTP ${put.status}`);
  }

  const saveRes = await workerCtx.post('/api/workers/me/documents/save', {
    data: { docType, filePath },
  });
  expect(saveRes.status(), `documents/save(${docType}) deve responder 200`).toBe(200);
}
