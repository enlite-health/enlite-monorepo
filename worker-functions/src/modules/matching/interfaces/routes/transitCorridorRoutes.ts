/**
 * transitCorridorRoutes — POST /api/admin/map/corridor
 *
 * O corredor logístico do /admin/mapa: um par prestador×paciente por chamada.
 *
 * 🔒 RATE LIMIT POR STAFF, não por IP. O Cloud Run fica atrás de balanceador, e
 * ali todos os requests chegam com o mesmo IP — limite por IP seria global e
 * derrubaria a recrutadora seguinte, não quem enumerou. O teto é generoso para
 * o uso real (clicar pinos de uma lista de 5 km) e apertado para varredura: a
 * rota devolve relação entre DUAS pessoas, e sem limite ela é um gerador de
 * matriz de distâncias — a mesma enumeração que fez o teto do mapa cair de
 * 5.000 para 500 pontos.
 */
import { Router, Request, Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { TransitCorridorController } from '../controllers/TransitCorridorController';
import type { GetTransitCorridorUseCase } from '../../application/GetTransitCorridorUseCase';
import type { PermissionMiddleware } from '@modules/identity';
import { ADMIN_PATIENTS_FAMILY } from '@modules/identity/permissions';

/** 60/min por staff: ~1 clique por segundo sustentado, muito acima do uso humano. */
export const corridorRateLimit = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
  keyGenerator: (req: Request) => {
    const uid = req.user?.uid;
    if (uid) return `staff:${uid}`;
    // `ipKeyGenerator` e não `req.ip` cru: em IPv6 cada cliente recebe um /128
    // dentro de um bloco imenso, então chave por endereço exato deixa a mesma
    // pessoa trocar de IP à vontade e furar o limite. O helper normaliza para o
    // prefixo. A própria lib acusa isto em tempo de boot — foi assim que apareceu.
    return `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
  },
});

export function createTransitCorridorRoutes(
  staffOnly: (req: Request, res: Response, next: () => void) => void,
  permissions: PermissionMiddleware,
  useCase: Pick<GetTransitCorridorUseCase, 'execute'>,
): Router {
  const router = Router();
  const controller = new TransitCorridorController(useCase);
  // Célula declarada no sync main→stage (06/09/2026): sem ela o deny-when-undeclared do trem ABAC reprova o inventário.
  // O corredor parte do DOMICÍLIO do paciente (lat/lng): a MESMA célula do container de endereço (D286; lex C7).
  const perm = permissions.family(ADMIN_PATIENTS_FAMILY);
  router.post('/map/corridor', staffOnly, perm.require('patient_address', 'read'), corridorRateLimit, (req: Request, res: Response) =>
    controller.getCorridor(req, res));
  return router;
}
