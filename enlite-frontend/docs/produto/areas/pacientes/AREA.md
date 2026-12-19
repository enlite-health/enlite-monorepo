# Pacientes

Cadastro, estado e ficha do paciente, com os catálogos que a ficha usa.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Pacientes** (`/admin/patients`): lista com filtros e cria paciente novo. Permissão: patient:read, patient:create.
- **Kanban de pacientes** (`/admin/patients/kanban`): vê os pacientes em colunas por estado; só leitura, o estado vem do fluxo automático. Permissão: patient:read.
- **Ficha del Paciente** (`/admin/patients/:id`): edita a identidade, muda o estado e trabalha oito abas: Datos Clínicos, Red de Apoyo, Documentos, Admisión, Servicio Contratado, Itinerario, Informes diarios e Historial. Dois cartões de Datos Clínicos são só "Próximamente". Permissão: uma permissão por cartão (patient_identity, patient_clinical, patient_services e outras).
- **Roles de grupos** (`/admin/patient-chat-roles`): mantém os papéis dos grupos de WhatsApp do paciente. Permissão: patient:read.
- **Obras sociales** (`/admin/obras-sociales e /:code`): lista, cria e completa a obra social por cartões (dados, empregados, contratos, pacientes). Permissão: catalog_insurance_providers:read.
- **Catálogos do projeto terapêutico** (`/admin/catalogos/objetivos-especificos, /actividades, /motivos-de-salida, /guardias`): mantém as opções que o time escolhe na ficha; desativa, nunca apaga. Permissão: catalog_* de cada catálogo.
