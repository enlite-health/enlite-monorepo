# Usuários e acessos

Quem entra no painel e o que cada grupo pode.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Usuarios** (`/admin/users`): cria, redefine a senha e elimina usuários do painel. Permissão: user_management:read.
- **Accesos y permisos** (`/admin/access e subtelas`): mantém grupos, permissões, vínculos de área, funções por país e vê o histórico de mudanças. Permissão: permission_management:read ou area_membership:read.
- **Mi perfil** (`/admin/mi-cuenta`): vê a própria conta, o idioma, os próprios acessos e o vínculo com o Tactiq. Permissão: own_tactiq_link:read só na seção do Tactiq.
