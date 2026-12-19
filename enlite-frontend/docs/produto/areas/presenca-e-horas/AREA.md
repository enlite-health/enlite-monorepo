# Presença e horas

Conferir o ponto e as horas trabalhadas.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Horas Ana Care** (`/admin/anacare/horas`): confere as horas do mês por paciente, sincroniza e exporta. Permissão: anacare_hours:read.
- **Horas Ana Care do paciente** (`/admin/anacare/horas/:patientId`): valida ou contesta turnos e envia o comprovante. Permissão: anacare_hours:validate, integration:execute.
- **Revisión de presencia** (`/admin/presencia/revision`): resolve turnos com exceção, aprova ajustes de horário e fecha ou reabre o período. Permissão: presence_exception:review, presence_time:decide, payroll_period:close.
