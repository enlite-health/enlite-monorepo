/**
 * periskopeEnvioStub — dublê HTTP do Periskope para os testes de ENVIO (POST /v1/message/send) e de NOTA (POST /v1/note/create).
 *
 * Irmão de `periskopeStubServer.ts` (que só atende GET /v1/chats). Diferença: aqui TODA requisição recebida é gravada em `calls`
 * (método, caminho, corpo) — a prova de "0 envio" é `calls` vazio; a prova de "1 envio" é `calls` com 1 item. A API do teste aponta
 * para `host.docker.internal:<porta>` (docker-compose.test.yml → PERISKOPE_BASE_URL); nada sai da máquina.
 *
 * Porta: `PERISKOPE_STUB_PORT` (default 9911, a mesma do compose). Quem sobe a stack em outra porta passa a mesma env aos dois lados.
 */
import http from 'http';

export interface ChamadaPeriskope {
  method: string;
  url: string;
  body: string;
}

export interface PeriskopeEnvioStub {
  calls: ChamadaPeriskope[];
  /** Só os envios (`POST …/message/send`). */
  envios: () => ChamadaPeriskope[];
  limpar: () => void;
  close: () => Promise<void>;
}

export function periskopeStubPort(): number {
  return Number(process.env.PERISKOPE_STUB_PORT ?? 9911);
}

export async function startPeriskopeEnvioStub(port = periskopeStubPort()): Promise<PeriskopeEnvioStub> {
  const calls: ChamadaPeriskope[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      if (req.method === 'POST' && req.url?.endsWith('/message/send')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'queued', unique_id: `stub-${calls.length}`, queue_id: 'q-1' }));
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => resolve());
  });
  return {
    calls,
    envios: () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/message/send')),
    limpar: () => { calls.length = 0; },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
