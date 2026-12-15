/**
 * prescreening-talentum-stub.ts — servidor HTTP minimo no lugar da API da Talentum para o e2e do pre-screening (spec 120, T706).
 *
 * O botao Publicar ainda cria o projeto na Talentum (a API do monolito aponta `TALENTUM_API_BASE_URL` para `host.docker.internal:9914`,
 * ver docker-compose.test.yml) e, sem alguem na porta, o publish responde 502 "fetch failed". Este stub atende so as rotas do
 * publish; nao guarda corpo de nada alem do necessario para devolver o projeto criado. Dados inventados, zero rede externa.
 * Mesmo contrato do `TalentumV2Stub` do monolito (worker-functions/src/.../__tests__/talentumV2Stub.ts), reduzido: aquele arquivo e
 * CommonJS do outro pacote e o Playwright do front nao o importa.
 */
import http from 'http';
import { randomUUID } from 'crypto';

interface Projeto { _id: string; name: string; status: string; publicId: string; slug: string; title: string; description: string; questions: unknown[] }

export function serveTalentumStub(port: number): Promise<{ close: () => Promise<void> }> {
  const projetos = new Map<string, Projeto>();
  const json = (res: http.ServerResponse, status: number, body?: unknown, headers: Record<string, string | string[]> = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(status === 204 || body === undefined ? undefined : JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const url = new URL(req.url ?? '/', 'http://stub');
      const m = /^\/projects\/([^/]+)(\/.*)?$/.exec(url.pathname);
      const sub = m?.[2] ?? '';
      const p = m ? projetos.get(m[1]) : undefined;

      if (req.method === 'POST' && url.pathname === '/auth/login') {
        return json(res, 200, { ok: true }, { 'Set-Cookie': ['tl_auth=stub-auth', 'tl_refresh=stub-refresh'] });
      }
      if (req.method === 'POST' && url.pathname === '/projects') {
        const id = `stub-proj-${randomUUID()}`; // unico: talentum_project_id tem indice unico e o banco do e2e sobrevive entre rodadas
        projetos.set(id, { _id: id, name: String(body.name ?? ''), status: 'DRAFT', publicId: randomUUID(), slug: `slug-${id}`, title: '', description: '', questions: [] });
        return json(res, 201, { projectId: id });
      }
      if (req.method === 'GET' && url.pathname === '/projects') {
        const all = [...projetos.values()];
        return json(res, 200, { count: all.length, projects: all.map(({ _id, name, status }) => ({ _id, name, status, type: 'FULL', myRole: 'OWNER' })) });
      }
      if (!p) return json(res, 404, { message: 'stub: projeto/rota nao coberto' });
      if (req.method === 'GET' && sub === '') return json(res, 200, { project: { _id: p._id, name: p.name, status: p.status, type: 'FULL', myRole: 'OWNER' } });
      if (req.method === 'GET' && sub === '/prescreening') {
        return json(res, 200, {
          _id: `presc-${p._id}`, projectId: p._id, title: p.title, publicId: p.publicId, slug: p.slug, active: p.status === 'IN_PROGRESS',
          timestamp: '2026-10-02T10:00:00.000Z', jobDescription: { text: p.description, truncated: false }, questions: p.questions,
        });
      }
      if (req.method === 'PATCH' && sub === '/prescreening') {
        p.title = String(body.title ?? p.title);
        p.questions = (body.questions as unknown[]) ?? [];
        return json(res, 204);
      }
      if (req.method === 'PUT' && sub === '/prescreening/job-description') {
        p.description = String(body.text ?? '');
        return json(res, 200, { text: p.description, truncated: false });
      }
      if (req.method === 'POST' && sub === '/init') { p.status = 'IN_PROGRESS'; return json(res, 200); }
      if (req.method === 'PUT' && sub === '/pause') { p.status = 'PAUSED'; return json(res, 200); }
      if (req.method === 'PUT' && sub === '/resume') { p.status = 'IN_PROGRESS'; return json(res, 200); }
      if (req.method === 'POST' && sub === '/complete-submodule') return json(res, 204);
      if (req.method === 'DELETE' && sub === '') { projetos.delete(p._id); return json(res, 204); }
      return json(res, 404, { message: 'stub: rota nao coberta' });
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => resolve({ close: () => new Promise<void>((done) => server.close(() => done())) }));
  });
}
