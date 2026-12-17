/**
 * Porta (spec 124, CA-1/CA-3): quem pode ter o SQL ad-hoc (`db.query.readonly`) no conector claude.ai.
 * A decisão é por CÉLULA (`mcp_db_query:read`) do staff dono do token — nunca por `role`.
 * Fail-closed: email desconhecido ou qualquer erro => `false`.
 */
export interface DbQueryAccessGuard {
  canQuery(email: string): Promise<boolean>;
}
