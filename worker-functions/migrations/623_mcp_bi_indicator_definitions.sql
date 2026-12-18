-- Migration 623 (spec 125, Fase 3): definicoes oficiais dos indicadores nas tabelas que o conector claude.ai (enlite_mcp_ro) le.
--
-- So comentarios de catalogo (sem DDL/DML). O texto de cada COMMENT e o "(2) Texto NOVO" de
-- specs/125-mcp-bi-guia-de-negocio/evidencias/definicoes.md, literal, com a fonte citada na linha acima.
-- O comando substitui o comentario inteiro: cada texto novo repete o comentario anterior no comeco e acrescenta o bloco "Indicadores:".
-- Nenhum numero de contagem e escrito aqui, so regras. Sem PII, sem texto clinico.
-- ROLLBACK: migrations/pending/ROLLBACK_623_mcp_bi_indicator_definitions.sql (restaura o comentario anterior).

SET LOCAL lock_timeout = '5s';

-- fonte: 17-embudo-completos.md:23-37 (o que a coluna agrega; pessoas em vaga viva), :57-59 (SQL da coluna do Kanban); filtro de vaga viva de 04-vacantes-abiertas.md:42-46; esperado-2026-12-18.md linha P1.
COMMENT ON TABLE worker_job_applications IS
$c$Candidaturas de workers a vagas - só permitido se documents_status = approved

Indicadores:
- "Completado" / "Completos" (estoque). Duas definições oficiais: (a) estoque = quantas pessoas estão na coluna Completos do Kanban: contar worker_id distintos com application_funnel_stage IN ('COMPLETED','QUALIFIED','IN_DOUBT') cuja candidatura está em vaga viva (job_postings com deleted_at nulo, is_draft=false, status em SEARCHING, SEARCHING_REPLACEMENT, RAPID_RESPONSE, PENDING_ACTIVATION); a coluna do Kanban em si conta candidaturas (linhas) com esses 3 estágios, sem filtro de vaga; contar só COMPLETED cru é errado (o card mostrava 4 por isso). (b) entrou em Completado na semana: ver worker_job_application_stage_history. Responder as duas, nomeadas. fonte: docs/funcionalidades/gestao-a-vista/indicadores/17-embudo-completos.md:23-37,57-59.$c$;

-- fonte: SKILL.md:30; 17-embudo-completos.md:23-37; esperado linha P1 (SQL de `application_id` distintos com `new_value='COMPLETED'`).
COMMENT ON TABLE worker_job_application_stage_history IS
$c$Indicadores:
- "Foram para Completado" na semana (entrada, não estoque). Contar application_id distintos (1 por prestador x vaga) com new_value = 'COMPLETED' e created_at dentro da semana. Quem moveu não é gravado, então não há corte por pessoa. Fica fora da métrica principal de colocados nos enquadres. Existe também o estoque "Completos" (ver worker_job_applications): são duas definições oficiais, responder as duas, nomeadas. fonte: .claude/skills/relatorio-enquadres/SKILL.md:30 e docs/funcionalidades/gestao-a-vista/indicadores/17-embudo-completos.md:23-37.$c$;

-- fonte: 11-profesionales-bloqueados.md:11-16 (cadastro incompleto), :36-40 (não confundir com o card Bloqueados do funil); `merged_into_id is null` e `status='INCOMPLETE_REGISTER'` vêm do SQL do esperado P2.
COMMENT ON TABLE workers IS
$c$Workers (Acompañantes Terapéuticos e Cuidadores). Schema simplificado: apenas campos ativamente utilizados.

Indicadores:
- "Profesionales bloqueados" (por cadastro incompleto). "Bloqueados" tem duas definições oficiais, responder as duas, nomeadas: (a) por cadastro: contar workers com merged_into_id nulo e status = 'INCOMPLETE_REGISTER' (falta dado ou documento; é estoque, em grande parte importação antiga, não fila de ação); (b) barrados em vaga viva: pessoas que tentaram se candidatar e foram barradas, ver worker_blocked_applications. fonte: docs/funcionalidades/gestao-a-vista/indicadores/11-profesionales-bloqueados.md:11-16,36-40.$c$;

-- fonte: 15-embudo-bloqueados.md:11-12, :42-49 (SQL atual), :61-62 (outros motivos); 11-profesionales-bloqueados.md:39-40; esperado linha P2.
COMMENT ON TABLE worker_blocked_applications IS
$c$Instrumentação de tentativas de postulação bloqueadas por assertWorkerCanApply. Sem FK para workers/job_postings — tolera merges e soft-deletes. Isolado dos triggers das migrations 183 e 189.

Indicadores:
- "Bloqueados" do funil (barrados em vaga viva). Contar worker_id distintos com blocked_reason = 'registration_incomplete' cujo job_posting_id é de vaga viva (job_postings com deleted_at nulo, is_draft=false, status em SEARCHING, SEARCHING_REPLACEMENT, RAPID_RESPONSE, PENDING_ACTIVATION). Outros motivos (worker_not_found, worker_disabled) não entram. É outra coisa que "Profesionales bloqueados" (cadastro incompleto, ver workers): duas definições oficiais, responder as duas, nomeadas. fonte: docs/funcionalidades/gestao-a-vista/indicadores/15-embudo-bloqueados.md:11-12,42-49,61-62 e 11-profesionales-bloqueados.md:39-40.$c$;

-- fonte: 03-pacientes-activos.md:55-61 (SQL `status='ACTIVE'` com `deleted_at IS NULL`); fluxo-paciente-vacante-itinerario.md:96-98, 104-108 (régua de horas = status), :98 (total = Ativo); 33-embudo-de-pacientes.md:17-26, 51-57; esperado linhas P3, P4, P8, P15.
COMMENT ON TABLE patients IS
$c$Uma linha = um paciente; o número do caso é o número do paciente, e a vaga é <paciente>#<ordinal> (nunca o número do paciente). status é o quadro A (paciente/admissão); o paciente sai de Admissão no lançamento da vaga, não no rascunho.

Indicadores (sempre com deleted_at nulo; status deriva das horas cobertas no itinerário: 0h = SEARCHING, alguma hora mas não o total = REPLACEMENT, total = ACTIVE):
- "Pacientes activos": contar status = 'ACTIVE'. Não olha vaga nem equipe.
- "En búsqueda" e "en reemplazo": contar status = 'SEARCHING' (Búsqueda) e status = 'REPLACEMENT' (Reemplazo), cada um.
- "Equipo completo" por paciente: o paciente com todas as horas cobertas é o status = 'ACTIVE' (mesma contagem de "Pacientes activos"). Por caso armado (titulares + suplentes), ver job_postings: duas definições oficiais, responder as duas, nomeadas.
- "Embudo de pacientes" (Solicitantes, Admisión, Agendadas, Vacantes), coorte de um período (padrão: últimos 30 dias): Solicitantes = pacientes com created_at no período, em qualquer status. Admisión = desses, os com status IN ('ADMISSION','PENDING_ADMISSION','ACTIVE') OU com alguma linha em patient_status_history (patient_id) com new_value nesses valores. Vacantes = desses, os com ao menos uma vaga em job_postings (patient_id) com is_draft=false e deleted_at nulo, em qualquer status (vaga fechada conta). Agendadas = ver admission_appointments (outra coorte). As etapas não são subconjuntos uma da outra: dar um número por etapa e não calcular conversão como funil exato. fonte: docs/funcionalidades/gestao-a-vista/indicadores/33-embudo-de-pacientes.md:17-26,51-57.
fonte dos três primeiros: indicadores/03-pacientes-activos.md:55-61 e docs/referencia/fluxo-paciente-vacante-itinerario.md:96-98,104-108.$c$;

-- fonte: 33-embudo-de-pacientes.md:23-24, :55-56; esperado linha P15.
COMMENT ON TABLE admission_appointments IS
$c$A booked admission-interview slot: patient + host + time + Meet/calendar refs. UNIQUE(host_email, slot_start) é a trava anti-corrida do nosso lado (defense-in-depth junto com o re-check ao vivo da agenda). host_email = e-mail da atendente atribuída quando ADMISSION_HOST_ROSTER_ENABLED=true; id da agenda do país quando false. host_display_name é SEMPRE o nome genérico da equipe — é o que o paciente vê, e a identidade da atendente nunca é exposta a ele. Migrations 252/256/283.

Indicadores:
- "Agendadas" do embudo de pacientes: contar patient_id distintos com created_at no período (o momento em que o agendamento foi criado; o paciente pode ter sido criado antes do período). É outra coorte que Solicitantes/Admisión/Vacantes (ver patients). fonte: docs/funcionalidades/gestao-a-vista/indicadores/33-embudo-de-pacientes.md:23-24,55-56.$c$;

-- fonte: 04-vacantes-abiertas.md:15-26, :42-46; 01-equipos-armados.md:11-20, :52-61, :66-73 (SQL de reprodução); fluxo:98; esperado linhas P7 e P8 (ordem das regras e baldes conferida contra o SQL rodado em 18/12).
COMMENT ON TABLE job_postings IS
$c$Vagas de trabalho disponíveis para workers

Indicadores:
- "Vacantes abiertas": contar vagas com deleted_at nulo, is_draft=false e status IN ('SEARCHING','SEARCHING_REPLACEMENT','RAPID_RESPONSE','PENDING_ACTIVATION') (buscando, buscando substituição, resposta rápida, pendente de ativação). Rascunho, apagada, suspensa e fechada não contam. Mover card no Kanban não muda este número. fonte: docs/funcionalidades/gestao-a-vista/indicadores/04-vacantes-abiertas.md:15-26,42-46.
- "Equipos armados" / "equipo completo" por caso armado (vaga viva, tabelas job_postings + encuadres). Duas definições oficiais, responder as duas, nomeadas: (a) por caso armado: classificar cada vaga viva em um balde; ARMADA = titulares distintos >= providers_needed E suplentes distintos >= 10. Titular = encuadres.worker_id distintos com resultado = 'SELECCIONADO' e role = 'TITULAR'; suplente = idem com role = 'RAPID_RESPONSE'. Antes disso: providers_needed nulo ou não numérico = SEM_CONFIG; há SELECCIONADO e nenhum com role preenchido = PENDENTE_CLASSIFICACAO; o resto = POR_ARMAR. A régua de 10 suplentes é constante de domínio, não coluna; ARMADA tende a 0. Informar também os outros baldes. (b) por paciente: ver patients (status 'ACTIVE' = todas as horas cobertas). fonte: docs/funcionalidades/gestao-a-vista/indicadores/01-equipos-armados.md:11-20,52-61 e docs/referencia/fluxo-paciente-vacante-itinerario.md:98.$c$;

-- fonte: SKILL.md:25-26 (Realizados = `starts_at` na semana; participantes não removidos), :28-29 (por `created_at` e `added_by_uid`); esperado linhas P9 e P10 (o SQL inclui eventos cancelados e conta `release_kind is distinct from 'removed'`).
COMMENT ON TABLE enquadre_event_participants IS
$c$Uma linha = um prestador na lista de um enquadre (enquadre_events). created_at = hora em que a pessoa entrou na lista (reconvocação conta de novo); added_by_uid = quem do time a adicionou. Para contar colocados: só participantes não removidos.

Indicadores (convocado = participante com release_kind nulo ou diferente de 'removed'; semana = segunda a domingo, fuso America/Argentina/Buenos_Aires):
- "Convocados por dia" (enquadres realizados): contar convocados agrupados pelo dia (fuso Buenos Aires) de enquadre_events.starts_at, via event_id. Inclui participantes de enquadres cancelados (enquadre_events.status = 'cancelled'): dizer quantos enquadres do dia foram cancelados. Quando pedirem "de hoje até segunda", somar só os dias pedidos. fonte: .claude/skills/relatorio-enquadres/SKILL.md:25-26.
- "Convocados por coordenadora" (convocações feitas na semana): contar convocados com created_at dentro da semana (de enquadres de qualquer semana), agrupados por added_by_uid; o nome vem de users.display_name (users.firebase_uid = added_by_uid), usar só o PRIMEIRO nome do time, nunca dado de prestador. Reconvocação conta de novo; se pedirem pessoas, contar worker_id distintos e dizer a diferença. fonte: .claude/skills/relatorio-enquadres/SKILL.md:28-29.$c$;

-- fonte: SKILL.md:25-26; esperado linha P12 (62 encuadres / 55 vacantes / 508 convocados em 18/12; a fórmula da média é a do esperado, não do SKILL: marcado no texto).
COMMENT ON TABLE enquadre_events IS
$c$Evento de enquadre (spec 052): uma reunião de uma entrevistadora com N prestadores de uma vaga. O resultado do prestador mora em application_funnel_stage, não aqui.

Indicadores (semana = segunda a domingo, fuso America/Argentina/Buenos_Aires):
- "Encuadres por vacante" e "promedio de personas por encuadre" (semana): encuadres = contar enquadre_events com starts_at dentro da semana (mesma regra e mesmo total da tela /admin/enquadres; inclui cancelados). Vacantes = job_posting_id distintos desses eventos; encuadres por vacante = encuadres / vacantes. Média de pessoas por encuadre: o SKILL não define a média; usar convocados (enquadre_event_participants com release_kind nulo ou diferente de 'removed' desses eventos) / encuadres, e DIZER na resposta que essa foi a média usada e que inclui cancelados. "Criados na semana" é outra contagem (created_at do evento): só usar se pedirem "criados". fonte: .claude/skills/relatorio-enquadres/SKILL.md:25-26.$c$;

-- fonte: SKILL.md:31; esperado linha P14.
COMMENT ON TABLE job_posting_audit_log IS
$c$Append-only audit log de mutações em job_postings. NÃO confundir com domain_events (fila de integração) nem outbox (at-least-once delivery). Cada linha é imutável e registra um evento discreto de mudança.

Indicadores:
- "Links de publicação criados" (semana = segunda a domingo, fuso America/Argentina/Buenos_Aires): contar linhas com field_name = 'social_short_links' e changes->'before' igual a JSON null (jsonb_typeof(changes->'before') = 'null'), com created_at dentro do período. Uma linha = um link criado. O canal "site" não passa por este log e não conta: dizer isso na resposta. fonte: .claude/skills/relatorio-enquadres/SKILL.md:31.$c$;
