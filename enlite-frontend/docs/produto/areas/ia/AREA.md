# IA

O que a IA pede ao time e os textos que ela usa.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Pedidos de la IA** (`/admin/pedidos-ia`): lê os pedidos e decide: aprovar, aprovar com comentário, recusar. Permissão: pedidos_ia:read; pedidos_ia:decidir para decidir.
- **Prompts de IA** (`/admin/prompts-ia`): edita os três textos que a IA usa e simula antes de salvar. Permissão: ai_prompt:read; ai_prompt:update para editar.
