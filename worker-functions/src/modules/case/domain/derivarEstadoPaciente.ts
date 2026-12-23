/**
 * derivarEstadoPaciente — a regra de horas do quadro A, por PACIENTE (cadeia Fase 15, DX-15.6).
 *
 * A regra (D427, `#DEC-02`, `#REGRA-03`): com o itinerário montado, zero horas cobertas → búsqueda
 * (`SEARCHING`); todo serviço com vacante viva cheio → activo (`ACTIVE`); senão → reemplazo
 * (`REPLACEMENT`), decidido pelo paciente inteiro, nunca por serviço.
 *
 * - Só alocar move (`#REGRA-37`): selecionar, Equipe de Resposta Rápida e o quadro C não mudam horas,
 *   então não mudam o resultado.
 * - Sem itinerário montado não deriva (D429) — com UMA exceção (D1046): todo serviço com vacante viva 100%
 *   coberto monta sozinho (`deveMontarSozinho`) e vai a activo. Parcial ou zero continua esperando o botão
 *   "Itinerario listo": a trava da D429 existe contra a búsqueda em massa dos antigos, e 100% só produz activo.
 * - Não conta ausência/substituição datada (invariante 9): a entrada é a cobertura SEMANAL da conta
 *   da Fase 7 (`buildServiceCoverages`), e `total` é o `total` dela (soma das faixas vigentes, mesmo laço).
 * - Estado manual e funil de admissão nunca são tocados; serviço sem vacante viva não conta.
 *
 * Função pura: sem I/O, sem relógio. `null` = não mexe. A derivação que escreve é
 * `PatientStatusDerivation`, sempre por `movePatientStatus`.
 *
 * A ordem das guardas é load-bearing: cada uma é a ÚNICA barreira do seu caso (as sabotagens da
 * fase dependem disso) — por isso não há lista de "deriváveis" antes delas.
 */
import {
  ADMISSION_FUNNEL_STATUSES,
  isPatientStatus,
  type PatientStatus,
} from './enums/PatientStatus';

export interface ServicoParaDerivar {
  temVacanteViva: boolean;
  cobertas: number;
  total: number;
}

export interface EntradaDerivacao {
  status: string | null;
  montado: boolean;
  servicos: readonly ServicoParaDerivar[];
}

/** Estados manuais (D430): en espera, suspendido temporalmente, alta, baja. */
export const MANUAIS: readonly PatientStatus[] = ['ON_HOLD', 'SUSPENDED', 'ALTA', 'DISCHARGED'] as const;

/** Coluna "admisión": sai dela só no lançamento (Fase 5, invariante 7). */
export const FUNIL = ADMISSION_FUNNEL_STATUSES;

/**
 * A regra de HORAS pura (guardas 4-9, na ordem original): independe do estado atual. É o que `derivarEstadoPaciente` usa depois das
 * guardas de estado (1-3) e o que `resolverRetomada` (retomar/reativar, F3) usa direto — o estado de partida é humano
 * (`ON_HOLD`/`SUSPENDED`/`DISCHARGED`) e as guardas (2) e (3) o recusariam. `null` = a regra não decide.
 */
export function derivarPelasHoras(e: EntradaDerivacao): PatientStatus | null {
  // (4) itinerário não montado (D429)
  if (!e.montado) return null;
  // (5) só serviço com vacante viva conta
  const vivos = e.servicos.filter((s) => s.temVacanteViva);
  if (vivos.length === 0) return null;
  // (6) serviço vivo SEM faixa vigente: sem régua, não deriva (spec 056 §6.1)
  if (vivos.some((s) => s.total === 0)) return null;
  // (7) zero horas cobertas no paciente
  const somaCobertas = vivos.reduce((soma, s) => soma + s.cobertas, 0);
  if (somaCobertas === 0) return 'SEARCHING';
  // (8) todo serviço cheio
  if (vivos.every((s) => s.cobertas >= s.total)) return 'ACTIVE';
  // (9) por paciente
  return 'REPLACEMENT';
}

export function derivarEstadoPaciente(e: EntradaDerivacao): PatientStatus | null {
  const { status } = e;
  // (1) fora do vocabulário (inclui `null` e `DISCONTINUED`)
  if (!isPatientStatus(status)) return null;
  // (2) estado manual
  if (MANUAIS.includes(status)) return null;
  // (3) funil de admissão
  if ((FUNIL as readonly string[]).includes(status)) return null;
  // (4)-(9) as horas
  return derivarPelasHoras(e);
}

/**
 * D1046 (substitui em parte a D448.1): paciente SEM montagem cujo itinerário está 100% coberto — a regra de horas, se ele estivesse
 * montado, daria `ACTIVE` — monta sozinho. Reusa `derivarEstadoPaciente` inteira (as guardas 1-3 de estado e 5-6 de serviço valem
 * igual), nunca uma conta paralela. Parcial e zero → `false`: a D429 segue barrando (parcial continua no botão).
 */
export function deveMontarSozinho(e: EntradaDerivacao): boolean {
  if (e.montado) return false;
  return derivarEstadoPaciente({ ...e, montado: true }) === 'ACTIVE';
}
