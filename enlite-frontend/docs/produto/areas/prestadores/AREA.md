# Prestadores

Consultar, validar e organizar os prestadores.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Prestadores** (`/admin/workers`): lista com filtros, exporta e convida para a reunião de apresentação. Permissão: worker:read; worker:export para exportar.
- **Ficha do prestador** (`/admin/workers/:id`): vê e edita o perfil, valida documentos e marca celular perdido. Abas Encuadre, Documentos e Disponibilidad; Financiero e Historial são só "Próximamente". Permissão: worker, worker_document, worker_device:revoke.
- **Etiquetas** (`/admin/tags`): cria, edita e elimina as etiquetas que marcam prestadores. Permissão: tag:read.
- **Duplicados** (`/admin/dedup`): revisa contas com o mesmo telefone, unifica ou descarta, e desfaz pelo histórico. Permissão: dedup:read, dedup:execute.
