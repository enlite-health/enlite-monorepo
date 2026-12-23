/**
 * attendance-stub.ts — o attendance-service (repo próprio, fora deste monorepo) ocupado por um servidor HTTP local, aberto pelo spec (spec 133 C4).
 * A API do e2e já aponta para esta porta (`docker-compose.test.yml`, ATTENDANCE_SERVICE_URL). "Attendance sem resposta" = não abrir o stub:
 * a conexão é recusada de verdade. Contrato servido: `POST /internal/v1/presence/lookup`.
 */
import { createServer } from 'http';

export interface AttendanceStub {
  /** Ocorrências que a API perguntou, na ordem. */
  asked: string[];
  close(): Promise<void>;
}

/** Abre o stub respondendo `status` para toda ocorrência consultada. */
export async function openAttendanceStub(status: 'NONE' | 'OPEN'): Promise<AttendanceStub> {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/internal/v1/presence/lookup') {
        res.writeHead(404).end();
        return;
      }
      const ids = (JSON.parse(raw) as { occurrence_ids: string[] }).occurrence_ids;
      asked.push(...ids);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(ids.map((id) => ({ occurrence_id: id, worker_id: null, status, exit_source: null }))));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(process.env.E2E_ATTENDANCE_STUB_PORT ?? 9917), '0.0.0.0', resolve);
  });
  return {
    asked,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
