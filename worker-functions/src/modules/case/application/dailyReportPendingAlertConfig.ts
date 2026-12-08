/** Config do alerta do informe pendente (DC-5). Env ausente ou inválida = o default do desenho. */
export interface DailyReportPendingAlertConfig {
  /** `DAILY_REPORT_PENDING_LOOKBACK_H`: quantas horas para trás o detector olha as saídas fechadas (48): limita a rajada do 1º disparo a 2 dias de atraso. */
  lookbackHours: number;
}

const positive = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export function dailyReportPendingAlertConfigFromEnv(env: NodeJS.ProcessEnv = process.env): DailyReportPendingAlertConfig {
  return { lookbackHours: positive(env.DAILY_REPORT_PENDING_LOOKBACK_H, 48) };
}
