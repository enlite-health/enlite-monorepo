import { logger } from '@shared/logging/Logger';
import type { ResolvedAuthz } from '@modules/identity/permissions';
import { AGENT_TENANT_ID } from '../domain/AgentCapabilityCells';
import type { DbQueryAccessGuard } from '../application/DbQueryAccessGuard';

/** Célula que libera o SQL ad-hoc do conector (spec 124). Constante literal: é o consumidor que o scanner do catálogo reconhece. */
const MCP_DB_QUERY_CELL = 'mcp_db_query:read';

interface StaffLookup {
  findByEmail(email: string): Promise<{ firebaseUid: string } | null>;
}

interface AuthzResolver {
  resolve(uid: string, tenantId: string): Promise<ResolvedAuthz>;
}

/**
 * email -> staff ativo -> `PermissionService.resolve` -> ACTIVE + célula `mcp_db_query:read`.
 * Mesma semântica de `PermissionService.can`, escrita com `cells.includes(<literal>)` para o catálogo enxergar o consumidor.
 */
export class PermissionDbQueryAccessGuard implements DbQueryAccessGuard {
  constructor(
    private readonly staff: StaffLookup,
    private readonly authz: AuthzResolver,
  ) {}

  async canQuery(email: string): Promise<boolean> {
    try {
      const admin = await this.staff.findByEmail(email);
      if (!admin) return false;
      const resolved = await this.authz.resolve(admin.firebaseUid, AGENT_TENANT_ID);
      if (resolved.status !== 'ACTIVE') return false;
      const cells = resolved.permissions;
      return cells.includes(MCP_DB_QUERY_CELL);
    } catch (err) {
      // Sem email/uid no log: só a classe do erro.
      logger.error({ error: err instanceof Error ? err.name : 'error' }, 'mcp: falha ao checar a célula mcp_db_query:read (negado)');
      return false;
    }
  }
}
