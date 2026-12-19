# Gestão

Números da operação, mapa e custos.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Gestión a la Vista** (`/admin/dashboard`): vê o retrato da operação em blocos, só leitura. Permissão: dashboard:read e uma permissão por bloco.
- **Mapa** (`/admin/mapa`): escolhe um paciente ou um prestador e vê quem está perto. Permissão: worker_address:read, patient_address:read.
- **Costos de la plataforma** (`/admin/custos`): vê a fatura do mês; só pela URL, sem item de menu. Permissão: platform_costs:read.
