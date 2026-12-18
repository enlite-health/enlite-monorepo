import { Request, Response, NextFunction } from 'express';
import { markRouteClass } from '../permissions/infrastructure/catalog/routeClass';

/**
 * Middleware de autenticação mock para testes E2E
 * 
 * Este middleware permite que testes E2E se autentiquem sem precisar
 * de um servidor Firebase real. Ele verifica tokens no formato mock_
 * e extrai as informações do usuário.
 * 
 * Para usar em testes E2E, envie header:
 * Authorization: Bearer mock_<base64_encoded_user_data>
 */
export function mockAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  // Só ativar quando USE_MOCK_AUTH=true
  if (process.env.USE_MOCK_AUTH !== 'true') {
    return next();
  }

  // Rotas públicas que não precisam de auth (incluindo webhooks com autenticação própria)
  // /api/admin/setup é público também em prod (bootstrap): o que barra lá é o
  // gate ADMIN_SETUP_ENABLED + countAdmins(), e o e2e afirma exatamente isso.
  // `/api/admin/me/tactiq-link/callback` (spec 049 F4): o Tactiq redireciona o NAVEGADOR para cá, sem Bearer — a prova de
  // identidade é o `state` single-use criado pelo POST autenticado. Em produção o mock nem roda (USE_MOCK_AUTH off).
  // `/.well-known` entra aqui pelo MESMO motivo de `/api/internal/`: são rotas
  // de serviço com guard próprio (`X-Internal-Secret`/OIDC). Sem isso o mock
  // devolveria 401 antes do guard real rodar — e o e2e não conseguiria ler o
  // catálogo nem o inventário de rotas do app de pé.
  // `/v1/persons/` (T138): rota serviço a serviço com o mesmo guard interno; token de usuário é recusado POR ELE (403).
  // `/regua/acao` (spec 123 SUP-17): link assinado do e-mail, público; a prova é o token HMAC do link, não um Bearer.
  const publicPaths = ['/health', '/api/test/auth/token', '/api/jobs', '/api/workers/lookup', '/api/vacancies/', '/api/webhooks/', '/api/webhooks-test/', '/api/internal/', '/api/public/', '/api/docs', '/api/admin/setup', '/api/admin/me/tactiq-link/callback', '/.well-known', '/v1/persons/', '/api/account-link/undo/', '/api/admin/auth/telemetry', '/api/test/auth/verify', '/regua/acao'];
  // Exceção a `/api/internal/`: o guard desta é staff-ou-chave (a chave da Luz), que no mock lê o `req.user` daqui, como /api/admin/workers/by-phone.
  const staffOrApiKeyInternal = req.path === '/api/internal/regua/inbound-reply';
  if (!staffOrApiKeyInternal && publicPaths.some(path => req.path === path || req.path.startsWith(path))) {
    return next();
  }

  const authHeader = req.headers.authorization;
  
  if (!authHeader) {
    return res.status(401).json({
      success: false,
      error: 'Authorization header required',
    });
  }

  const token = authHeader.replace('Bearer ', '');

  // Verificar se é um token mock
  if (!token.startsWith('mock_')) {
    // Em modo mock, apenas tokens mock_* são válidos — rejeitar tudo mais
    return res.status(401).json({
      success: false,
      error: 'Invalid credentials',
    });
  }

  try {
    // Extrair dados do token mock
    const base64Data = token.replace('mock_', '');
    const userData = JSON.parse(Buffer.from(base64Data, 'base64').toString());

    // Validar campos obrigatórios
    if (!userData.uid || !userData.email) {
      return res.status(401).json({
        success: false,
        error: 'Invalid mock token: uid and email required',
      });
    }

    // Adicionar usuário à requisição
    (req as any).user = {
      uid: userData.uid,
      email: userData.email,
      // DP-20: o mock modela login com e-mail verificado (o que o e2e sempre supôs); só
      // `email_verified: false` explícito no token simula a conta e-mail/senha sem verificar.
      emailVerified: userData.email_verified !== false,
      role: userData.role || 'worker',
      // Tipo de conta (D294) — o token mock pode trazê-lo explícito; sem ele, a ponte por `role`.
      account_type: userData.account_type ?? null,
      // Jurisdição do staff no e2e — espelha o custom claim `country` do
      // Identity Platform. Ausente segue ausente (fail-closed, sem default).
      country: userData.country,
    };

    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      error: 'Invalid mock token format',
    });
  }
}

/**
 * Endpoint para criar sessão de teste
 * Útil para testes automatizados criarem usuários de teste
 */
export function createMockAuthEndpoints(app: any) {
  if (process.env.USE_MOCK_AUTH !== 'true') {
    return;
  }

  // Endpoint para criar token de teste
  app.post('/api/test/auth/token', markRouteClass((req: Request, res: Response) => {
    const { uid, email, role, email_verified } = req.body;

    if (!uid || !email) {
      return res.status(400).json({
        success: false,
        error: 'uid and email required',
      });
    }

    const tokenData = Buffer.from(JSON.stringify({
      uid,
      email,
      role: role || 'worker',
      ...(typeof email_verified === 'boolean' ? { email_verified } : {}),
      iat: Date.now(),
      exp: Date.now() + 3600000, // 1 hora
    })).toString('base64');

    const mockToken = `mock_${tokenData}`;

    res.json({
      success: true,
      data: {
        token: mockToken,
        uid,
        email,
        role,
      },
    });
  }, 'public'));

  // Endpoint para verificar token
  app.get('/api/test/auth/verify', mockAuthMiddleware, markRouteClass((req: Request, res: Response) => {
    const user = (req as any).user;
    
    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Not authenticated',
      });
    }

    res.json({
      success: true,
      data: user,
    });
  }, 'public'));

  console.log('✅ Mock auth endpoints registered for E2E testing');
}
