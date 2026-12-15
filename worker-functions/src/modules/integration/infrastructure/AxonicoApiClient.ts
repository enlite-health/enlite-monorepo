/**
 * AxonicoApiClient — implementação HTTP da porta `IAxonicoApiClient`.
 *
 * Fluxo e formatos medidos por HTTP real em 18/09/2026 contra PRODUÇÃO do Axonico (não existe
 * sandbox conhecido) — ver `docs/funcionalidades/integracao-axonico/estado-integracao-axonico.md`.
 * NENHUM teste desta suíte chama a API real: `fetch` é sempre mockado (regra dura da change).
 *
 * Padrões copiados (DESENHO, não código literal — ver cabeçalhos de cada método):
 *   - Fábricas `fromEnv()`/`fromSecretManager()`/`create()` e cache de token em memória:
 *     `TalentumApiClient.ts`.
 *   - Base URL configurável por env, com default de produção: `AnaCareClient.ts` (`DEFAULT_BASE_URL`
 *     + `process.env.<X>_BASE_URL`). NÃO copiado: o `BASE_URL` hardcoded de
 *     `TalentumApiClient.ts:28` — esse não aceita override e quebraria a F4 (e2e contra stub).
 *   - Re-login em 401 com UM retry, closure local (nunca estado da instância, nunca loop):
 *     `AnaCareSessionClient.buildForceReloginFetch`/`requestRaw`. Diferença medida: lá o gatilho é
 *     403/302; aqui é 401 (copiado o DESENHO, não o código de status).
 */

import { logger } from '@shared/logging';
import { countryToTimezone } from '@shared/locale/CountryTimezone';
import type {
  IAxonicoApiClient,
  AxonicoPatientMatch,
  AxonicoPatientLookupMiss,
  DedupeParams,
  SubmitComprobanteParams,
  AxonicoSubmitResult,
} from '../domain/IAxonicoApiClient';
import {
  AxonicoValidationError,
  AxonicoBusinessError,
  AxonicoAuthError,
  AxonicoIndeterminateWriteError,
} from './AxonicoErrors';
import { maskDni } from '../domain/documentNumber';

// ─────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────

/**
 * Default de produção — confirmado por prova real em 18/09/2026: é o host que serve
 * `POST /api/login`, `POST /api/paciente/filter`, `POST /api/comprobante/filter` e
 * `PUT /api/comprobante` (comprobante `1407706`). `api.his.axonico.ar` é o FRONT (SPA), nunca a
 * API — nunca usar como default aqui.
 */
const DEFAULT_BASE_URL = 'https://api.apiws.axonico.ar';
const SECRET_USERNAME = 'axonico-username';
const SECRET_PASSWORD = 'axonico-password';
const TAG = '[AxonicoApiClient]';

// Constantes de contrato — SÓ estas, nunca `matricula` (que é derivada da sessão).
const TIPO_PREST = 'P';
const PRESTACION_MEDICAMENTO = 'P';
/** "SIN DEFINIR PROFESIONAL" — decisão revisável (design.md §F1), não verdade eterna. */
const MATRICULA_SOLICITANTE = '999999';

// ─────────────────────────────────────────────────────────────────
// Internal session type
// ─────────────────────────────────────────────────────────────────

interface AxonicoSession {
  accessToken: string;
  /**
   * Matrícula do profissional logado — SHALL vir da resposta de login (`medico.matricula`,
   * MEDIDO por HTTP real em 18/09/2026: é bloco IRMÃO de `data`, ao lado de `links`,
   * `menuOpcionesNiveles` e `permisos` — `data.matricula` nunca existiu), NUNCA de uma constante
   * literal (risco de faturamento: um `matricula` hardcoded lançaria a prestação para a
   * matrícula ERRADA se a credencial mudar). Decisão desta implementação (design.md deixa
   * "resposta do login OU `medicoParametroPortal/filter`" em aberto): usamos o campo da resposta
   * do login por ser o dado já disponível no mesmo passo, sem uma segunda chamada de rede a cada
   * `ensureAuth()`. Se o Axonico não devolver `medico.matricula` (ausente, vazio ou inválido) no
   * login, o login falha explicitamente — nunca cai num valor cravado.
   */
  matricula: string;
}

// ─────────────────────────────────────────────────────────────────
// Response shapes (medidos) — só o suficiente para o parse, não o contrato completo
// ─────────────────────────────────────────────────────────────────

interface AxonicoLoginResponseBody {
  data?: { accessToken?: string };
  /**
   * `unknown`, não `string`: MESMO motivo já documentado em `AxonicoMedicoParametroPortalEntry`
   * — esta API comprovadamente serializa numérico como string em outros campos. `parseMatricula`
   * decide o que é matrícula válida, nunca um `as`.
   */
  medico?: { matricula?: unknown };
}

interface AxonicoPacienteCoberturaEstado {
  estado?: unknown;
  descripcion?: string;
}

interface AxonicoPacienteCobertura {
  /** Índice interno do Axonico (1 dígito) — é ISSO que `comprobante/filter` e o PUT esperam como
   *  `nro_cobertura`, medido 24/09/2026: `nro_afiliado` (19 dígitos) devolve
   *  400 "Alguno de los valores del filtro no es válido para su campo." */
  nro_cobertura?: string;
  nro_afiliado?: string;
  obra_social?: string;
  plan?: string;
  /** Pode vir ausente — cobertura sem `estado` reconhecível NÃO conta como ativa. */
  estado?: AxonicoPacienteCoberturaEstado;
}

interface AxonicoPacienteFilterEntry {
  historia_clinica?: string;
  coberturas?: AxonicoPacienteCobertura[];
}

interface AxonicoPacienteFilterResponseBody {
  data?: AxonicoPacienteFilterEntry[];
}

interface AxonicoComprobanteFilterResponseBody {
  data?: unknown[];
}

interface AxonicoSubmitResponseBody {
  data?: {
    numero_comprobante?: string;
    cod_autorizacion?: string;
    detalle?: Array<{ cod_autorizacion?: string | null }>;
  };
}

interface AxonicoMedicoParametroPortalEntry {
  // `unknown`, não `number`: a asserção de tipo do `as` não é validação, e esta API comprovadamente
  // serializa numérico como string em outros campos (`cantidad: String(cantidad)` no submit) — o
  // parse runtime de `getCantidadMaxPrestaciones` decide o que é número válido (D371).
  cantidad_max_prestaciones?: unknown;
}

interface AxonicoMedicoParametroPortalResponseBody {
  data?: AxonicoMedicoParametroPortalEntry[];
}

interface AxonicoErrorResponseBody {
  data?: { errors?: Record<string, string[]>; message?: string };
  // Raiz — nem sempre o Axonico embrulha o erro em `data` (medido em prd 24/09/2026:
  // `POST /api/comprobante/filter` devolveu 400 sem `data.message`, motivo real perdido em
  // silêncio). `message` cobre o padrão Laravel; `error` é o formato-string alternativo.
  message?: string;
  error?: string;
}

// Teto do corpo cru guardado em log/mensagem — nunca o payload inteiro (pode ser grande e vir de
// proxy/HTML de erro).
const MAX_ERROR_BODY_LENGTH = 500;
// DNI, historia_clinica, nro_afiliado, telefone — todos numéricos com 6+ dígitos. Redigir por
// PADRÃO (qualquer sequência), não por nome de campo: o corpo cru de erro não tem schema
// conhecido, e a regra dura do módulo é "texto clínico/PII nunca sai" — errar para o lado de
// redigir demais é seguro aqui, errar pra menos não é.
const LONG_DIGIT_SEQUENCE = /\d{6,}/g;

function redigirSequenciasLongas(texto: string): string {
  return texto.replace(LONG_DIGIT_SEQUENCE, '<redigido>');
}

function truncar(texto: string, max: number): string {
  return texto.length > max ? texto.slice(0, max) : texto;
}

/** `estado.descripcion` normalizado (trim, minúsculo, sem acento) === 'activo'. `estado` ausente
 *  ou `descripcion` não-string NÃO conta como ativa — nunca cai para `[0]` por omissão. */
function isCoberturaAtiva(cobertura: AxonicoPacienteCobertura): boolean {
  const descricao = cobertura.estado?.descripcion;
  if (typeof descricao !== 'string') return false;
  const normalizada = descricao
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();
  return normalizada === 'activo';
}

/** `undefined` quando o corpo é vazio ou não é JSON válido (HTML de proxy, texto plano) — nunca
 *  lança, o chamador decide o fallback. */
function parseAxonicoErrorBody(rawBody: string): AxonicoErrorResponseBody | undefined {
  if (!rawBody.trim()) return undefined;
  try {
    return JSON.parse(rawBody) as AxonicoErrorResponseBody;
  } catch {
    return undefined;
  }
}

/** Ordem de prioridade medida contra o que o Axonico realmente devolve: `data.message` (formato
 *  já visto em prod) → `message`/`error` na raiz (formatos alternativos, nunca vistos ainda mas
 *  prováveis — proxy Laravel-like) → o corpo cru truncado (motivo real, mesmo sem chave conhecida)
 *  → só cai no fallback mudo `HTTP ${status}` se o corpo estiver de fato vazio. */
function extrairMensagemDeErro(
  body: AxonicoErrorResponseBody | undefined,
  corpoCruTruncado: string,
  status: number,
): string {
  const candidatos = [body?.data?.message, body?.message, typeof body?.error === 'string' ? body.error : undefined];
  for (const candidato of candidatos) {
    if (candidato) return redigirSequenciasLongas(candidato);
  }
  return corpoCruTruncado || `HTTP ${status}`;
}

// ─────────────────────────────────────────────────────────────────
// AxonicoApiClient
// ─────────────────────────────────────────────────────────────────

export class AxonicoApiClient implements IAxonicoApiClient {
  private readonly username: string;
  private readonly password: string;
  private readonly baseUrl: string;
  /** Relógio injetável — nunca `Date.now()` direto no corpo de `submitComprobante` (D370: teste
   *  roda com relógio fixado). Default de produção usa o relógio real. */
  private readonly now: () => Date;
  private session: AxonicoSession | null = null;

  constructor(username: string, password: string, baseUrl?: string, now?: () => Date) {
    this.username = username;
    this.password = password;
    this.baseUrl = baseUrl ?? DEFAULT_BASE_URL;
    this.now = now ?? (() => new Date());
  }

  // ── Static factories (padrão TalentumApiClient/AnaCareClient) ───────────

  /** Usa `AXIONICO_USERNAME`/`AXIONICO_PASSWORD` do ambiente (nomes medidos no `.env` real, com
   *  o "I" — não normalizamos a grafia deles). Intencionado para local/teste. */
  static fromEnv(now?: () => Date): AxonicoApiClient {
    const username = process.env.AXIONICO_USERNAME;
    const password = process.env.AXIONICO_PASSWORD;
    if (!username || !password) {
      throw new Error(`${TAG} fromEnv: AXIONICO_USERNAME and AXIONICO_PASSWORD must be set`);
    }
    const baseUrl = process.env.AXONICO_BASE_URL;
    return new AxonicoApiClient(username, password, baseUrl, now);
  }

  /** Busca as credenciais no GCP Secret Manager. Para produção (Cloud Run). */
  static async fromSecretManager(now?: () => Date): Promise<AxonicoApiClient> {
    // Dynamic require mantém o GCP SDK fora do bundle de teste quando não usado (padrão
    // TalentumApiClient/AnaCareClient).
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { SecretManagerServiceClient } = require('@google-cloud/secret-manager') as {
      SecretManagerServiceClient: new () => {
        accessSecretVersion(req: { name: string }): Promise<[{
          payload?: { data?: { toString(): string } };
        }]>;
      };
    };
    const client = new SecretManagerServiceClient();
    const project = process.env.GCP_PROJECT_ID ?? 'enlite-prd';

    const [usernameRes] = await client.accessSecretVersion({
      name: `projects/${project}/secrets/${SECRET_USERNAME}/versions/latest`,
    });
    const [passwordRes] = await client.accessSecretVersion({
      name: `projects/${project}/secrets/${SECRET_PASSWORD}/versions/latest`,
    });

    const username = usernameRes.payload?.data?.toString();
    const password = passwordRes.payload?.data?.toString();
    if (!username || !password) {
      throw new Error(`${TAG} fromSecretManager: secrets returned empty values`);
    }

    const baseUrl = process.env.AXONICO_BASE_URL;
    return new AxonicoApiClient(username, password, baseUrl, now);
  }

  /** Fábrica preferencial: env quando presente (local/test), Secret Manager em produção. */
  static async create(now?: () => Date): Promise<AxonicoApiClient> {
    if (process.env.AXIONICO_USERNAME && process.env.AXIONICO_PASSWORD) {
      return AxonicoApiClient.fromEnv(now);
    }
    return AxonicoApiClient.fromSecretManager(now);
  }

  // ── Private: login e request com re-login em 401 (um retry, sem loop) ──

  /**
   * Login é, ele mesmo, uma chamada ao terceiro (`POST /api/login`) — início/fim/duração e erro
   * carregando status HTTP são logados aqui, no MESMO padrão de `withReauth`/`throwTypedError`
   * (que só cobrem as chamadas AUTENTICADAS). Nunca loga `username`/`password`/`accessToken`
   * (credencial, nunca sai em log) nem `matricula` (identifica o profissional logado).
   */
  private async login(): Promise<AxonicoSession> {
    const startedAt = Date.now();
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          login_sist: this.username,
          pass_encrypt_sist: this.password,
          origen: 'web',
        }),
      });
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const errorMessage = err instanceof Error ? err.message : String(err);
      logger.error({ msg: `${TAG} login — falha de rede (sem resposta HTTP)`, durationMs, errorMessage });
      throw err;
    }
    const durationMs = Date.now() - startedAt;

    if (!res.ok) {
      logger.error({ msg: `${TAG} login — HTTP não-2xx`, status: res.status, durationMs });
      throw new Error(`${TAG} login failed — HTTP ${res.status}`);
    }

    const body = (await res.json()) as AxonicoLoginResponseBody;
    const accessToken = body.data?.accessToken;
    const matricula = parseMatricula(body.medico?.matricula);

    if (!accessToken) {
      logger.error({ msg: `${TAG} login — HTTP 200 mas data.accessToken ausente na resposta`, durationMs });
      throw new Error(`${TAG} login succeeded but data.accessToken was not present`);
    }
    if (matricula === null) {
      // Falha explícita — nunca cai num `matricula` cravado (risco de faturamento, design.md §F1).
      logger.error({ msg: `${TAG} login — HTTP 200 mas medico.matricula ausente na resposta`, durationMs });
      throw new Error(`${TAG} login succeeded but medico.matricula was not present`);
    }

    logger.info({ msg: `${TAG} login — OK`, durationMs });
    const session: AxonicoSession = { accessToken, matricula };
    this.session = session;
    return session;
  }

  private async ensureSession(): Promise<AxonicoSession> {
    if (this.session === null) {
      return this.login();
    }
    return this.session;
  }

  /**
   * Executa `fn` com a sessão atual; em 401, faz UM re-login e repete `fn` exatamente uma vez
   * (closure local via o parâmetro `attempt`, não estado da instância — mesmo desenho de
   * `AnaCareSessionClient.buildForceReloginFetch`). Um segundo 401 é erro definitivo, sem
   * terceira tentativa.
   *
   * `allowReplay` (default `true`) é `false` só para a ESCRITA (`put()`/`submitComprobante`): um
   * 401 não prova que o servidor deixou de aplicar o `PUT /api/comprobante` (token pode expirar
   * entre o processamento e a resposta; a borda pode devolver 401 com o PUT já aplicado) —
   * replayar arriscaria faturar duas vezes e registrar uma. LEITURA continua replayando (login,
   * `findPatientByDni`, `checkExistingComprobante`, `getCantidadMaxPrestaciones`).
   *
   * Também é o ponto ÚNICO de instrumentação de TODA chamada autenticada (as 4 acima) — início/fim
   * com duração (`durationMs`), e o erro (quando houver) sempre carrega `method`+`path`+`status`,
   * nunca só "falhou". `path` já identifica QUAL chamada é essa no log — nunca corpo da
   * requisição/resposta (poderia levar `historia_clinica`/`nro_cobertura` do Axonico).
   */
  private async withReauth<T>(
    method: string,
    path: string,
    fn: (session: AxonicoSession) => Promise<Response>,
    parseSuccess: (res: Response) => Promise<T>,
    options: { allowReplay?: boolean } = {}
  ): Promise<T> {
    const { allowReplay = true } = options;
    const startedAt = Date.now();
    const session = await this.ensureSession();

    let res: Response;
    try {
      res = await fn(session);
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const errorMessage = err instanceof Error ? err.message : String(err);
      logger.error({ msg: `${TAG} falha de rede (sem resposta HTTP)`, method, path, durationMs, errorMessage });
      throw err;
    }

    if (res.status === 401) {
      logger.warn({ msg: `${TAG} 401 recebido — disparando re-login`, method, path, durationMs: Date.now() - startedAt, allowReplay });
      this.session = null;

      if (!allowReplay) {
        // Sessão já invalidada acima (próxima chamada — de qualquer método — relogará), mas ESTA
        // escrita não é repetida: ver AxonicoIndeterminateWriteError.
        logger.error({
          msg: `${TAG} 401 numa escrita — estado INDETERMINADO, não repetida automaticamente`,
          method,
          path,
          durationMs: Date.now() - startedAt,
        });
        throw new AxonicoIndeterminateWriteError(method, path);
      }

      const reloggedSession = await this.login();
      try {
        res = await fn(reloggedSession);
      } catch (err) {
        const durationMs = Date.now() - startedAt;
        const errorMessage = err instanceof Error ? err.message : String(err);
        logger.error({ msg: `${TAG} falha de rede (sem resposta HTTP) — após re-login`, method, path, durationMs, errorMessage });
        throw err;
      }

      if (res.status === 401) {
        logger.error({ msg: `${TAG} 401 persistente após re-login — sessão não recuperada`, method, path, durationMs: Date.now() - startedAt });
        throw new AxonicoAuthError(method, path);
      }
    }

    const durationMs = Date.now() - startedAt;

    if (!res.ok) {
      await this.throwTypedError(method, path, res, durationMs);
    }

    logger.info({ msg: `${TAG} chamada concluída`, method, path, status: res.status, durationMs });
    return parseSuccess(res);
  }

  /**
   * Erro do terceiro — SEMPRE carrega `status` HTTP e o código/mensagem que o Axonico devolveu
   * (`data.errors`/`data.message`), que é o "por quê" que o operador precisa (item 4 do
   * contrato). Loga ANTES de lançar — o erro tipado segue para o use case/controller decidir o
   * que fazer, mas o rastro no log já existe mesmo se o chamador não relogar o erro.
   */
  private async throwTypedError(method: string, path: string, res: Response, durationMs: number): Promise<never> {
    // TEXTO, não `.json()` direto: um corpo não-JSON (HTML de proxy, texto plano) virava `{}`
    // mudo e o motivo real do parceiro se perdia — medido em prd 24/09/2026
    // (`POST /api/comprobante/filter — HTTP 400: HTTP 400`, sem pista do porquê).
    const rawBody = await res.text().catch(() => '');
    const body = parseAxonicoErrorBody(rawBody);

    if (res.status === 422) {
      const fieldErrors = body?.data?.errors ?? {};
      logger.error({
        msg: `${TAG} erro do terceiro — HTTP 422 (validação)`,
        method,
        path,
        status: res.status,
        durationMs,
        fieldErrorKeys: Object.keys(fieldErrors),
      });
      throw new AxonicoValidationError(method, path, fieldErrors);
    }
    // 400/403/412/500 — erro de negócio/servidor. `axonicoBody` é o corpo cru (truncado e
    // redigido) que antes se perdia em silêncio — item 4 do contrato ("por quê" do terceiro).
    const axonicoBody = truncar(redigirSequenciasLongas(rawBody.trim()), MAX_ERROR_BODY_LENGTH);
    const message = extrairMensagemDeErro(body, axonicoBody, res.status);
    logger.error({
      msg: `${TAG} erro do terceiro — HTTP não-2xx (negócio/servidor)`,
      method,
      path,
      status: res.status,
      durationMs,
      axonicoMessage: message,
      axonicoBody,
    });
    throw new AxonicoBusinessError(method, path, res.status, message);
  }

  /**
   * `buildBody` recebe a sessão ATUAL no momento de cada tentativa — importante para
   * `checkExistingComprobante`/`submitComprobante`, cujo corpo carrega `matricula` (derivada da
   * sessão): se um 401 disparar re-login no meio da chamada, o retry monta o corpo de novo com a
   * sessão pós-relogin, nunca reaproveitando um `matricula` capturado antes do re-login.
   */
  private async post<T>(
    path: string,
    buildBody: (session: AxonicoSession) => unknown,
    parseSuccess: (res: Response) => Promise<T>
  ): Promise<T> {
    return this.withReauth(
      'POST',
      path,
      (session) =>
        fetch(`${this.baseUrl}${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
          },
          body: JSON.stringify(buildBody(session)),
        }),
      parseSuccess
    );
  }

  /** `allowReplay: false` (Conserto F1-3) — ver `withReauth`: um 401 no PUT nunca replaya. */
  private async put<T>(
    path: string,
    buildBody: (session: AxonicoSession) => unknown,
    parseSuccess: (res: Response) => Promise<T>
  ): Promise<T> {
    return this.withReauth(
      'PUT',
      path,
      (session) =>
        fetch(`${this.baseUrl}${path}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.accessToken}`,
          },
          body: JSON.stringify(buildBody(session)),
        }),
      parseSuccess,
      { allowReplay: false }
    );
  }

  // ── IAxonicoApiClient implementation ────────────────────────────

  async findPatientByDni(
    dni: string,
    onMiss?: (miss: AxonicoPatientLookupMiss) => void,
  ): Promise<AxonicoPatientMatch | null> {
    const docTipo = '0';
    const { httpStatus, entries: result } = await this.post<{ httpStatus: number; entries: AxonicoPacienteFilterEntry[] }>(
      '/api/paciente/filter',
      () => ({
        filters: {
          doc_tipo: docTipo,
          nro_doc: dni,
          estado: 'A',
          whereHas: { pacienteCobertura: { estado: 'A' } },
        },
        orderBy: { apellido_nombre: 'asc', historia_clinica: 'asc' },
        pagination: 15,
      }),
      async (res) => {
        const body = (await res.json()) as AxonicoPacienteFilterResponseBody;
        return { httpStatus: res.status, entries: body.data ?? [] };
      }
    );

    const entry = result[0];
    const historiaClinica = entry?.historia_clinica;
    const coberturas = entry?.coberturas ?? [];
    const coberturaAtivaIndex = coberturas.findIndex(isCoberturaAtiva);
    const nroCobertura = coberturaAtivaIndex >= 0 ? coberturas[coberturaAtivaIndex]?.nro_cobertura : undefined;

    logger.info({
      msg: `${TAG} findPatientByDni — seleção de cobertura ativa`,
      coberturasTotal: coberturas.length,
      coberturaAtivaIndex,
    });

    if (!entry || !historiaClinica || !nroCobertura) {
      // Só metadados + DNI mascarado: nunca o DNI inteiro nem o corpo cru do Axonico (PII).
      logger.warn({
        msg: `${TAG} findPatientByDni — sem paciente aproveitável`,
        dniMasked: maskDni(dni),
        dniDigits: dni.length,
        docTipo,
        httpStatus,
        resultCount: result.length,
        coberturasTotal: coberturas.length,
      });
      onMiss?.({ docTipo, httpStatus, resultCount: result.length });
      return null;
    }

    return { historiaClinica, nroCobertura };
  }

  async checkExistingComprobante(params: DedupeParams): Promise<boolean> {
    const { historiaClinica, nroCobertura, serviceCodes, serviceDate } = params;

    const count = await this.post<number>(
      '/api/comprobante/filter',
      (session) => ({
        filters: {
          historia_clinica: historiaClinica,
          nro_cobertura: nroCobertura,
          servicio_origen: serviceCodes.servicioOrigen,
          fecha_desde: `${formatDiaCivilParaAxonico(serviceDate)} 00:00:00`,
          fecha_hasta: `${formatDiaCivilParaAxonico(serviceDate)} 23:59:59`,
          whereIn: { estado: ['A', 'P'] },
          whereHasWith: {
            comprobanteDetalle: {
              codigo_especialidad: serviceCodes.codigoEspecialidad,
              codigo: serviceCodes.codigo,
              subcodigo: serviceCodes.subcodigo,
              matricula: session.matricula,
            },
          },
        },
        relations: ['comprobanteDetalle'],
        date_filter: 'fecha',
        pagination: -1,
      }),
      async (res) => {
        const body = (await res.json()) as AxonicoComprobanteFilterResponseBody;
        return (body.data ?? []).length;
      }
    );

    return count > 0;
  }

  async submitComprobante(params: SubmitComprobanteParams): Promise<AxonicoSubmitResult> {
    const { historiaClinica, nroCobertura, serviceCodes, serviceDate, cantidad } = params;

    // `fecha` = dia civil do pedido (`serviceDate`, string 'YYYY-MM-DD') + hora do INSTANTE do
    // envio (D370) — `this.now()`, nunca `Date.now()` direto, para o teste poder fixar o relógio.
    // A hora é a de Buenos Aires (não a local do processo): Cloud Run roda em UTC e a hora 3h à
    // frente tornava a prestação do dia "futura" (400 FECHA DE PRESTACION INCORRECTA).
    const fecha = `${formatDiaCivilParaAxonico(serviceDate)} ${formatTime(this.now())}`;

    const buildBody = (session: AxonicoSession) => {
      const detalle = omitEmptyStrings({
        servicio_origen: serviceCodes.servicioOrigen,
        prestacion_medicamento: PRESTACION_MEDICAMENTO,
        matricula: session.matricula,
        codigo: serviceCodes.codigo,
        subcodigo: serviceCodes.subcodigo,
        cantidad: String(cantidad),
        codigo_especialidad: serviceCodes.codigoEspecialidad,
      });

      const payload = omitEmptyStrings({
        historia_clinica: historiaClinica,
        servicio_origen: serviceCodes.servicioOrigen,
        tipo_prest: TIPO_PREST,
        nro_cobertura: nroCobertura,
        fecha,
        matricula_solicitante: MATRICULA_SOLICITANTE,
      });

      return { ...payload, detalle: [detalle] };
    };

    let result: AxonicoSubmitResult;
    try {
      result = await this.put<AxonicoSubmitResult>('/api/comprobante', buildBody, async (res) => {
        const body = (await res.json()) as AxonicoSubmitResponseBody;
        const numeroComprobante = body.data?.numero_comprobante;
        // ⚠️ cod_autorizacion vem do TOPO da resposta, não de detalle[0] (que veio `null` na prova
        // de 18/09/2026) — fixado por teste unitário dedicado.
        const codAutorizacion = body.data?.cod_autorizacion;
  
        if (!numeroComprobante || !codAutorizacion) {
          // Sucesso é status 200 E presença de numero_comprobante (design.md §F1) — não um booleano.
          throw new AxonicoBusinessError(
            'PUT',
            '/api/comprobante',
            res.status,
            'HTTP 200 sem numero_comprobante/cod_autorizacion no corpo — resposta inesperada'
          );
        }
  
      return { numeroComprobante, codAutorizacion };
      });
    } catch (err) {
      // Só `fecha`/`serviceDate`/`status`/`axonicoMessage` — NUNCA historia_clinica, nro_cobertura,
      // matrícula ou credenciais (PII). O erro tipado segue idêntico para o chamador.
      logger.error({
        msg: `${TAG} lançamento falhou — fecha enviado`,
        fecha,
        serviceDate,
        status: (err as { status?: number }).status,
        axonicoMessage: err instanceof AxonicoBusinessError ? err.message : undefined,
      });
      throw err;
    }

    logger.info({ msg: `${TAG} lançamento concluído — fecha enviado`, fecha, serviceDate });
    return result;
  }

  async getCantidadMaxPrestaciones(): Promise<number | null> {
    const entries = await this.post<AxonicoMedicoParametroPortalEntry[]>(
      '/api/medicoParametroPortal/filter',
      (session) => ({
        filters: { matricula: session.matricula },
        pagination: -1,
      }),
      async (res) => {
        const body = (await res.json()) as AxonicoMedicoParametroPortalResponseBody;
        return body.data ?? [];
      }
    );

    return parseCantidadMaxPrestaciones(entries[0]?.cantidad_max_prestaciones);
  }
}

/**
 * Parse runtime (não asserção de tipo) de `cantidad_max_prestaciones` — D371: sem leitura
 * CONFIÁVEL do teto, o use case recusa (`null`), nunca compara com NaN (que daria `hours > NaN`
 * = `false` e deixaria o lançamento passar, invertendo a regra).
 *
 * Aceita `number` finito e `string` numérica finita (a API serializa número como string em outros
 * campos — recusar `"24"` recusaria o caminho feliz real). Tudo mais (ausente, `null`, `NaN`,
 * `Infinity`, booleano, objeto, array, string não-numérica, ou número <= 0 — teto zero/negativo é
 * leitura sem sentido, não "teto zero recusa tudo") vira `null`.
 */
function parseCantidadMaxPrestaciones(raw: unknown): number | null {
  if (raw === null || raw === undefined) {
    return null;
  }

  let n: number;
  if (typeof raw === 'number') {
    n = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    n = Number(raw);
  } else {
    // boolean, object, array, "" ou qualquer outro tipo — nunca coerção implícita.
    return null;
  }

  if (!Number.isFinite(n) || n <= 0) {
    return null;
  }

  return n;
}

/**
 * Parse runtime (não asserção de tipo) de `medico.matricula` — mesma disciplina de
 * `parseCantidadMaxPrestaciones` (D371): sem leitura CONFIÁVEL da matrícula, o login recusa
 * (`null`), nunca cai num valor cravado (risco de faturamento, design.md §F1).
 *
 * Aceita `string` não-vazia (após trim) e `number` finito (vira `String(n)` — a API serializa
 * numérico como string em outros campos, mesmo motivo de `AxonicoMedicoParametroPortalEntry`).
 * Tudo mais (ausente, `null`, `""`, booleano, objeto, array, `NaN`/`Infinity`) vira `null`.
 */
function parseMatricula(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed !== '' ? trimmed : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw);
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────
// Helpers de formato
// ─────────────────────────────────────────────────────────────────

/**
 * `'YYYY-MM-DD'` → `dd/MM/yyyy`, medido no formato real do Axonico. Recebe o dia civil como
 * STRING (nunca `Date` — um dia civil não tem instante, e `Date` obrigaria escolher um fuso).
 * Parser honesto: LANÇA se a entrada não casar o formato esperado, em vez de produzir uma data
 * incorreta em silêncio.
 */
function formatDiaCivilParaAxonico(diaCivil: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(diaCivil);
  if (!match) {
    throw new Error(`${TAG} formatDiaCivilParaAxonico: '${diaCivil}' não é um dia civil 'YYYY-MM-DD'`);
  }
  const [, year, month, day] = match;
  return `${day}/${month}/${year}`;
}

const HORA_AXONICO = new Intl.DateTimeFormat('en-GB', {
  timeZone: countryToTimezone('AR'),
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** `HH:mm:ss` no fuso de Buenos Aires (independe do TZ do processo), medido no formato real do Axonico. */
function formatTime(date: Date): string {
  return HORA_AXONICO.format(date);
}

/**
 * Campos vazios são OMITIDOS do JSON, nunca `""` (medido — design.md §F1). Remove só chaves cujo
 * valor é a string vazia; `undefined`/`null` não são o caso medido aqui, então não são tratados.
 */
function omitEmptyStrings<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const result: Partial<T> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== '') {
      (result as Record<string, unknown>)[key] = value;
    }
  }
  return result;
}
