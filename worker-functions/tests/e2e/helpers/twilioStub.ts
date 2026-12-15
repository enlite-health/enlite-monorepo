import http from 'http';
import { AddressInfo } from 'net';

/**
 * twilioStub — stub HTTP do dublê do Twilio (spec 106, DF-11). A API de teste (NODE_ENV=test) aponta para ele por
 * `TWILIO_MESSAGING_DOUBLE_URL` e NUNCA toca api.twilio.com.
 *
 * Padrão: RECUSA (400) — só o teste que prova envio liga `accept`. As chamadas ficam registradas POR TELEFONE de destino:
 * cada teste lê só as suas (a ordem entre suítes não importa). Prova o NOSSO lado (o que mandamos, para quem), não o contrato
 * com o fornecedor.
 */
export interface TwilioStubCall {
  to: string;
  templateSlug: string | undefined;
}

export interface TwilioStub {
  port: number;
  mode: 'accept' | 'refuse';
  calls: TwilioStubCall[];
  /** Chamadas recebidas para ESTE telefone de destino. */
  callsFor: (phone: string) => TwilioStubCall[];
  close: () => Promise<void>;
}

export async function startTwilioStub(port = 9916): Promise<TwilioStub> {
  const calls: TwilioStubCall[] = [];
  const stub = { mode: 'refuse' } as TwilioStub;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
      let parsed: { to?: string; templateSlug?: string } = {};
      try { parsed = JSON.parse(body); } catch { /* corpo ilegível: registra vazio */ }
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
  await new Promise<void>((resolve) => server.listen(port, '0.0.0.0', resolve));
  stub.port = (server.address() as AddressInfo).port;
  stub.calls = calls;
  stub.callsFor = (phone) => calls.filter((c) => c.to === phone);
  stub.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return stub;
}
