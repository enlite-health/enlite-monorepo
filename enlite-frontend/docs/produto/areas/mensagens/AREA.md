# Mensagens de WhatsApp

Quais mensagens existem, em que estado estão na Meta e quando saem.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Plantillas** (`/admin/plantillas`): consulta o catálogo e o estado de cada mensagem na Meta. Permissão: messaging:read.
- **Nueva plantilla** (`/admin/plantillas/registrar`): escreve um rascunho, vê a prévia e as checagens; guardar não envia. Permissão: não vista no registro de telas.
- **Detalle de plantilla** (`/admin/plantillas/:slug`): lê o histórico e a justificativa da Meta; duplica e corrige. Permissão: não vista no registro de telas.
- **Mensajes por etapa** (`/admin/mensajes-por-etapa`): escolhe a mensagem que sai quando o candidato entra em cada etapa. Permissão: messaging:update.
