import express from 'express';
import request from 'supertest';
import { createMcpRoutes } from '../mcpRoutes';

// Sem mock do SDK: o `initialize` roda de verdade, então o teste morre se `instructions` sair do `new McpServer`.
describe('mcpRoutes — initialize devolve as instructions do servidor (spec 125)', () => {
  it('result.instructions é não vazio e cita db_query_readonly', async () => {
    const app = express();
    app.use(express.json());
    // `agentPrincipal` setado pula a autenticação legada (mesmo caminho da porta do agente).
    app.use((req, _res, next) => {
      (req as unknown as { agentPrincipal: unknown }).agentPrincipal = {};
      next();
    });
    app.use(
      '/mcp',
      createMcpRoutes({
        principalRepo: {} as never,
        auditor: {} as never,
        registry: { registerAll: jest.fn() } as never,
        serverName: 'test-mcp',
        serverVersion: '0.0.1',
      }),
    );

    const res = await request(app)
      .post('/mcp/v1')
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'jest', version: '0' },
        },
      });

    expect(res.status).toBe(200);
    expect(typeof res.body.result.instructions).toBe('string');
    expect(res.body.result.instructions.length).toBeGreaterThan(0);
    expect(res.body.result.instructions).toContain('db_query_readonly');
  });
});
