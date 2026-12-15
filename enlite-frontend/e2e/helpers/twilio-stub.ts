import http from 'http';

/**
 * Stub do dublê do Twilio (spec 106, DF-11) para os e2e de tela: a API de teste (NODE_ENV=test) aponta para ele por
 * `TWILIO_MESSAGING_DOUBLE_URL` (docker-compose.test.yml, porta 9916) e NUNCA toca api.twilio.com.
 * Padrão: RECUSA (400); o teste que prova envio liga `accept`. Registra por telefone de destino — o CI roda com
 * `workers: 1`, mas local é `fullyParallel`, então cada teste lê só as chamadas do SEU telefone semeado.
 */
export interface TwilioStubCall {
  to: string;
  templateSlug: string | undefined;
}

export interface TwilioStub {
  server: http.Server;
  mode: 'accept' | 'refuse';
  calls: TwilioStubCall[];
  callsFor: (phone: string) => TwilioStubCall[];
}

export function startTwilioStub(mode: 'accept' | 'refuse' = 'accept'): TwilioStub {
  const port = Number(process.env.TWILIO_STUB_PORT ?? 9916);
  const calls: TwilioStubCall[] = [];
  const stub: TwilioStub = { server: undefined as unknown as http.Server, mode, calls, callsFor: (p) => calls.filter((c) => c.to === p) };
  stub.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      let parsed: { to?: string; templateSlug?: string } = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        /* corpo ilegível: registra vazio */
      }
      calls.push({ to: String(parsed.to ?? ''), templateSlug: parsed.templateSlug });
      if (stub.mode === 'accept') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sid: `SMSTUB${calls.length}`, status: 'queued' }));
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'stub-refuse' }));
      }
    });
  });
  stub.server.listen(port, '0.0.0.0');
  return stub;
}
