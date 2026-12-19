# Encuadres e entrevistas

Eventos de encuadre, quem entrevista e a reunião de apresentação.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Encuadres** (`/admin/enquadres`): vê a lista global de eventos, filtra e cria evento. Permissão: enquadre_event:read E vacancy:read.
- **Entrevistadores** (`/admin/entrevistadores`): define quem atende encuadre e admissão, em quais países. Permissão: interview_host:read.
- **Invitación a presentación** (`/admin/invitacion-presentacion`): configura a reunião recorrente e vê os contadores de 30 dias. Permissão: messaging:read; messaging:update para salvar.
