import { Request, Response } from 'express';
import { DeleteUserByEmailUseCase } from '../../application/DeleteUserByEmailUseCase';
import { CreateAdminUserUseCase } from '../../application/CreateAdminUserUseCase';
import { ListAdminUsersUseCase } from '../../application/ListAdminUsersUseCase';
import { DeleteAdminUserUseCase } from '../../application/DeleteAdminUserUseCase';
import { ResetAdminPasswordUseCase } from '../../application/ResetAdminPasswordUseCase';
import { GetAdminProfileUseCase } from '../../application/GetAdminProfileUseCase';
import { AdminRepository } from '../../infrastructure/AdminRepository';
import { UserRepository } from '../../infrastructure/UserRepository';
import type { GoogleIdentityService } from '../../infrastructure/GoogleIdentityService';
import { LAST_MANAGER } from '../../application/DeleteAdminUserUseCase';
import { MENSAGEM_POR_CODIGO, STATUS_POR_CODIGO } from '../http/permissionErrorHttp';

export class AdminController {
  private deleteUserByEmailUseCase: DeleteUserByEmailUseCase;
  private createAdminUseCase = new CreateAdminUserUseCase();
  private listAdminsUseCase = new ListAdminUsersUseCase();
  private deleteAdminUseCase = new DeleteAdminUserUseCase();
  private resetPasswordUseCase = new ResetAdminPasswordUseCase();
  private getProfileUseCase = new GetAdminProfileUseCase();
  private adminRepo = new AdminRepository();

  /**
   * `googleIdentityService` vem de FORA (card #72, T287, rota `DELETE /users/by-email`): o adapter real do Identity Toolkit
   * só nasce na montagem (`src/index.ts`); o teste injeta um dublê (apagar conta no Google é efeito real e irreversível).
   */
  constructor(googleIdentityService: GoogleIdentityService) {
    const userRepository = new UserRepository();

    this.deleteUserByEmailUseCase = new DeleteUserByEmailUseCase(
      userRepository,
      googleIdentityService
    );
  }

  /**
   * DELETE /api/admin/users/by-email
   *
   * Deletes a user completely by email address:
   * 1. Finds user in database by email
   * 2. Removes from Google Identity Platform
   * 3. Removes all database records (cascading delete)
   *
   * Body: { email: string }
   * Requires admin role
   */
  async deleteUserByEmail(req: Request, res: Response): Promise<void> {
    try {
      const { email } = req.body;

      if (!email || typeof email !== 'string') {
        res.status(400).json({
          success: false,
          error: 'Email is required',
        });
        return;
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        res.status(400).json({
          success: false,
          error: 'Invalid email format',
        });
        return;
      }

      const result = await this.deleteUserByEmailUseCase.execute({ email, actorUid: req.user?.uid });

      if (result.isFailure) {
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      res.status(200).json({
        success: true,
        data: { message: 'User and all associated data deleted successfully' },
      });
    } catch (error: unknown) {
      console.error('Error in deleteUserByEmail endpoint');
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }

  // ========== Admin CRUD ==========

  /** POST /api/admin/setup — public bootstrap (auto-disables after first admin) */
  async setup(req: Request, res: Response): Promise<void> {
    try {
      const count = await this.adminRepo.countAdmins();
      if (count > 0) {
        res.status(403).json({ success: false, error: 'Setup already completed' });
        return;
      }

      const { email, displayName, department } = req.body;
      if (!email || !displayName) {
        res.status(400).json({ success: false, error: 'email and displayName are required' });
        return;
      }

      const result = await this.createAdminUseCase.execute({ email, displayName, department });
      if (result.isFailure) {
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      res.status(201).json({ success: true, data: result.getValue() });
    } catch (error) {
      console.error('Error in admin setup:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }

  /** POST /api/admin/users */
  async createAdminUser(req: Request, res: Response): Promise<void> {
    try {
      // `role` não é mais aceito no corpo (07/09): papel deixou de ser nível de
      // acesso; a conta nasce sem grupo e o gestor concede em `/admin/access`.
      const { email, displayName, department } = req.body;
      if (!email || !displayName) {
        res.status(400).json({ success: false, error: 'email and displayName are required' });
        return;
      }

      const result = await this.createAdminUseCase.execute({ email, displayName, department });
      if (result.isFailure) {
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      res.status(201).json({ success: true, data: result.getValue() });
    } catch (error) {
      console.error('Error creating admin user');
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }

  /** GET /api/admin/users */
  async listAdminUsers(req: Request, res: Response): Promise<void> {
    try {
      const limit = Math.min(parseInt(String(req.query.limit ?? '50')), 200);
      const offset = parseInt(String(req.query.offset ?? '0'));

      // Spec 078 (M2): `forGroupId` = grupo aberto no seletor de membro; só um UUID válido vale (o resto = sem contexto = staff, como sempre).
      const rawGroup = typeof req.query.forGroupId === 'string' ? req.query.forGroupId : '';
      const forGroupId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawGroup) ? rawGroup : null;

      const result = await this.listAdminsUseCase.execute(limit, offset, forGroupId);
      if (result.isFailure) {
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      const data = result.getValue();
      res.status(200).json({
        success: true,
        data: data.admins,
        pagination: { limit, offset, total: data.total },
      });
    } catch (error) {
      console.error('Error listing admin users');
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }

  /** DELETE /api/admin/users/:id */
  async deleteAdminUser(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const result = await this.deleteAdminUseCase.execute(id, req.user?.uid);
      if (result.isFailure) {
        // O MESMO status e a MESMA frase do painel — um mapa só (permissionErrorHttp).
        if (result.error === LAST_MANAGER) {
          res.status(STATUS_POR_CODIGO[LAST_MANAGER]).json({
            success: false,
            code: LAST_MANAGER,
            error: MENSAGEM_POR_CODIGO[LAST_MANAGER],
          });
          return;
        }
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      res.status(200).json({ success: true, data: { message: 'Admin user deleted' } });
    } catch (error) {
      console.error('Error deleting admin user');
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }

  /**
   * POST /api/admin/users/:id/reset-password
   * Generates a Firebase password-reset link and emails it to the user.
   * Returns the resetLink as fallback for the UI.
   */
  async resetAdminPassword(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const result = await this.resetPasswordUseCase.execute(id);
      if (result.isFailure) {
        res.status(400).json({ success: false, error: result.error });
        return;
      }

      res.status(200).json({
        success: true,
        data: {
          resetLink: result.getValue().resetLink,
          message: 'Password reset link generated',
        },
      });
    } catch (error) {
      console.error('Error resetting admin password');
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }

  /** GET /api/admin/auth/profile */
  async getProfile(req: Request, res: Response): Promise<void> {
    try {
      const uid = (req as any).user?.uid;
      if (!uid) {
        console.warn('[ADMIN-AUTH] /profile called without authenticated uid — returning 401');
        res.status(401).json({ success: false, error: 'Authentication required' });
        return;
      }

      const result = await this.getProfileUseCase.execute(uid);
      if (result.isFailure) {
        console.warn(`[ADMIN-AUTH] /profile denied | uid=${uid} reason=${result.error}`);
        res.status(404).json({ success: false, error: result.error });
        return;
      }

      res.status(200).json({ success: true, data: result.getValue() });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[ADMIN-AUTH] /profile error | ${msg}`);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
}
