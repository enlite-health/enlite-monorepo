# Vagas

Acompanhar cada vaga, do rascunho à publicação, e convidar prestadores.

Inventário de 19/12/2026 sobre o commit `980f1ad09`, lido de `src/presentation/` (rotas em `App.tsx`, menu em `config/adminNavigation.tsx`, permissões em `config/screenRegistry.ts`). Antes de decidir por uma linha daqui, abra a tela.

## Telas

- **Vacantes** (`/admin/vacancies`): lista as vagas com filtros, abre o detalhe, completa um rascunho e dá de baixa em lote. Não há botão de criar: a vaga nasce do serviço contratado do paciente. Permissão: vacancy:read.
- **Detalle de vacante** (`/admin/vacancies/:id`): vê a vaga e trabalha cinco abas: Reclutamiento, Encuadre, Preselección, Links e Anotaciones. Permissão: vacancy, funnel, match, prescreening, talentum, enquadre_event.
- **Borrador de vacante** (`/admin/vacancies/:id/borrador`): vê o que já se sabe de um rascunho e quantos dados faltam. Permissão: vacancy:update para completar.
- **Editar vacante** (`/admin/vacancies/:id/edit`): edita os dados da vaga e segue para a publicação. Permissão: não vista no registro de telas.
- **Configurar publicación** (`/admin/vacancies/:id/talentum`): revisa a descrição gerada por IA, configura as perguntas de pré-seleção e publica no Talentum. Permissão: talentum:create, prescreening:create.
- **Invitar prestadores** (`/admin/vacancies/:id/match`): vê prestadores perto do serviço, em mapa e lista por distância, e envia o convite por WhatsApp. Permissão: match:read, match:execute, messaging:send.
- **Revisión de domicilios pendientes** (`/admin/vacancies/pending-address-review`): resolve vagas sem domicílio confirmado do paciente. Permissão: vacancy:update.
- **Postulaciones bloqueadas** (`/admin/recruitment/blocked-attempts`): vê quem tentou se candidatar e foi bloqueado, por motivo. Permissão: recruitment_blocked:read.
