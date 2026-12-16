/**
 * acesso-do-cliente F3 (T305): o portão de duas rotas de `index.ts`.
 * `index.ts` não é importável em unit (fatos F4), então a ligação é lida do fonte.
 * O comportamento do guard (não-staff → 403, staff passa) é de
 * AuthMiddleware.authorization.test.ts; aqui prova-se que a rota USA o guard.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
const linha = (prefixo: string) => {
  const l = src.split('\n').filter((x) => x.startsWith(prefixo));
  expect(l).toHaveLength(1); // 0 = não medi
  return l[0];
};

describe('index.ts — guard de POST /api/jobs/refresh e classe de POST /api/admin/setup', () => {
  it('jobs/refresh exige staff (requireStaff), não só autenticação', () => {
    const l = linha("app.post('/api/jobs/refresh'");
    expect(l).toContain('authMiddleware.requireStaff()');
    expect(l).not.toContain('requireAuth');
  });

  it('admin/setup declara classe staff por marca e NÃO exige staff (bootstrap do 1º admin)', () => {
    const l = linha("app.post('/api/admin/setup'");
    expect(l).toContain('markRouteClass(');
    expect(src).toMatch(/\}\) as RequestHandler, 'staff'\)\);/);
    expect(l).not.toContain('requireStaff');
    expect(l).not.toContain('requireAuth');
  });
});

describe('canal app nas escritas do perfil (spec 077)', () => {
  it.each(['general-info', 'service-area', 'availability'])(
    'T-F2b-07 PUT /api/workers/me/%s passa por appChannel() depois do requirePermission',
    (rota) =>
      expect(linha("app.put('/api/workers/me/" + rota + "'")).toContain(
        "authMiddleware.requirePermission('worker', 'update'), appChannel(), (req: Request, res: Response) => {",
      ),
  );

  it('T-F2b-07 controle: PUT /api/workers/step e GET /api/workers/me/availability não passam por appChannel', () => {
    expect(linha("app.put('/api/workers/step'")).not.toContain('appChannel(');
    expect(linha("app.get('/api/workers/me/availability'")).not.toContain('appChannel(');
  });
});

describe('init com canal app (spec 077 D734)', () => {
  it('T-F0b-42 POST /api/workers/init passa por appChannel() depois do requireAuth', () =>
    expect(linha("app.post('/api/workers/init'")).toContain('authMiddleware.requireAuth(), appChannel(), (req: Request, res: Response) => {'));
});

describe('convocatórias de encuadre do prestador (spec 119, T105)', () => {
  it('GET exige requireAuth + célula worker:read; PUT exige requireAuth + worker:update + appChannel(); parâmetro é :eventId', () => {
    const get = linha("app.get('/api/workers/me/enquadres'");
    expect(get).toContain("authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req");
    const put = linha("app.put('/api/workers/me/enquadres/:eventId/response'");
    expect(put).toContain("authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), appChannel(), (req");
  });
});

describe('questionário de pré-seleção aberto da prestadora (spec 120, entrada na raiz)', () => {
  it('GET exige requireAuth + célula worker:read, sem :id (a identidade é só a do token)', () => {
    const get = linha("app.get('/api/workers/me/prescreening/open'");
    expect(get).toContain("authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req");
    expect(get).not.toContain(':id');
  });
});
