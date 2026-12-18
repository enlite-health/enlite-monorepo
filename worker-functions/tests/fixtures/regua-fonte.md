### 

### **FLUXO DO PROCESSO:** 

[https\://hub.camunda.io/share/349e505e-5db2-4e64-aa47-00d07568d0fb](https://hub.camunda.io/share/349e505e-5db2-4e64-aa47-00d07568d0fb)

**senha: enlitehealth**

## **Régua 01 · Convite (vaga fecha em 4 h)**

**No diagrama:** *Parte 1 · fases F1 Compatibles e F2 Invitados*

Gatilho: a vaga é criada na plataforma. O sistema busca ATs compatíveis em até 5 km; se forem menos de 50, amplia o raio para 10 km. Cada vaga gera um C0 individual no WhatsApp e por e-mail, mesmo que o AT já tenha recebido outro convite no dia, e o envio entra na fila de disparo. As inscrições fecham em 4 h, contadas só entre 8 h e 21 h. Quem recebe vai para a coluna Invitados. Compatíveis fora do raio ficam em Compatibles para o recrutamento.

### **C0 · Convite (T0, imediato), variante A — WhatsApp**

**Português (Brasil)**

`Olá, {nome}! Aqui é a Luz, da EnLite Health.`

`Temos uma vaga no seu perfil pertinho de você, em *{localidade}*.`

`👉 Serviço: {tipo_servico}`

`⏰ Turnos: {turnos}`

`📅 Início previsto: {data_inicio}`

`Veja os detalhes e se inscreva em um clique: {link_vaga}`

`[Quero me candidatar] [Declinar]`

**Español (Argentina)**

`¡Hola, {nome}! Soy Luz, de EnLite Health.`

`Tenemos una vacante para tu perfil muy cerca tuyo, en *{localidade}*.`

`👉 Servicio: {tipo_servico}`

`⏰ Turnos: {turnos}`

`📅 Inicio previsto: {data_inicio}`

`Mirá los detalles y postulate en un clic: {link_vaga}`

`[Quiero postularme] [Declinar]`

### **C0 · Convite (T0, imediato), variante B — WhatsApp**

**Português (Brasil)**

`{nome}, chegou um novo paciente perto de você, em *{localidade}* (caso {codigo_caso}).`

`⏰ {turnos} · 📅 início {data_inicio}`

`[Ver a vaga] [Declinar]`

**Español (Argentina)**

`{nome}, llegó un nuevo paciente cerca tuyo, en *{localidade}* (caso {codigo_caso}).`

`⏰ {turnos} · 📅 inicio {data_inicio}`

`[Ver la vacante] [Declinar]`

### **C0 · Convite (T0, imediato) — E-mail**

**Português (Brasil)**

`Assunto: Nova vaga perto de você em {localidade}`

`Olá, {nome}!`

`Temos uma vaga no seu perfil pertinho de você, em {localidade}.`

`Serviço: {tipo_servico} · Turnos: {turnos} · Início previsto: {data_inicio}`

`As inscrições ficam abertas por poucas horas e os horários de encuadre são preenchidos por ordem de inscrição.`

`[Botão: Quero me candidatar] → {link_vaga}`

`Não tem interesse? [Link: Declinar] → {link_declinar}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Nueva vacante cerca tuyo en {localidade}`

`¡Hola, {nome}!`

`Tenemos una vacante para tu perfil muy cerca tuyo, en {localidade}.`

`Servicio: {tipo_servico} · Turnos: {turnos} · Inicio previsto: {data_inicio}`

`Las inscripciones quedan abiertas por pocas horas y los horarios de encuadre se completan por orden de inscripción.`

`[Botón: Quiero postularme] → {link_vaga}`

`¿No te interesa? [Link: Declinar] → {link_declinar}`

`Un abrazo,`

`Luz — EnLite Health`

### **C0 · Convite (T0, imediato), versão vaga urgente (fora do teste A/B) — WhatsApp**

**Português (Brasil)**

`🔴 Vaga urgente em *{localidade}*, {nome}!`

`⏰ {turnos} · 📅 início {data_inicio}`

`Os horários de encuadre são preenchidos por ordem de inscrição: {link_vaga}`

`[Quero me candidatar] [Declinar]`

**Español (Argentina)**

`🔴 ¡Vacante urgente en *{localidade}*, {nome}!`

`⏰ {turnos} · 📅 inicio {data_inicio}`

`Los horarios de encuadre se completan por orden de inscripción: {link_vaga}`

`[Quiero postularme] [Declinar]`

### **C0 · Convite (T0, imediato), versão vaga urgente — E-mail**

**Português (Brasil)**

`Assunto: 🔴 Vaga urgente em {localidade}`

`Olá, {nome}!`

`Temos uma vaga urgente no seu perfil em {localidade}.`

`Turnos: {turnos} · Início previsto: {data_inicio}`

`Os horários de encuadre são preenchidos por ordem de inscrição.`

`[Botão: Quero me candidatar] → {link_vaga}`

`Não tem interesse? [Link: Declinar] → {link_declinar}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: 🔴 Vacante urgente en {localidade}`

`¡Hola, {nome}!`

`Tenemos una vacante urgente para tu perfil en {localidade}.`

`Turnos: {turnos} · Inicio previsto: {data_inicio}`

`Los horarios de encuadre se completan por orden de inscripción.`

`[Botón: Quiero postularme] → {link_vaga}`

`¿No te interesa? [Link: Declinar] → {link_declinar}`

`Un abrazo,`

`Luz — EnLite Health`

### **C-L1 · \+30 min sem se postular, variante A (teste A/B, 1 vaga) — WhatsApp**

**Português (Brasil)**

`⏰ {nome}, a vaga em *{localidade}* está recebendo inscrições agora.`

`Os horários de encuadre são preenchidos por ordem de inscrição. Que tal se inscrever agora para garantir o seu?`

`{link_vaga}`

`[Quero me candidatar] [Declinar]`

**Español (Argentina)**

`⏰ {nome}, la vacante en *{localidade}* está recibiendo inscripciones ahora.`

`Los horarios de encuadre se completan por orden de inscripción. ¿Te inscribís ahora para asegurar tu lugar?`

`{link_vaga}`

`[Quiero postularme] [Declinar]`

### **C-L1 · \+30 min sem se postular, variante B (teste A/B, 1 vaga) — WhatsApp**

**Português (Brasil)**

{nome}, ainda dá tempo\! 👉 \*{localidade}\* · ⏰ {turnos}

`Quem se inscreve primeiro escolhe primeiro o horário de encuadre: {link_vaga}`

`[Quero me candidatar] [Declinar]`

**Español (Argentina)**

{nome}, ¡todavía estás a tiempo\! 👉 \*{localidade}\* · ⏰ {turnos}

`Quien se inscribe primero elige primero su horario de encuadre: {link_vaga}`

`[Quiero postularme] [Declinar]`

### **C-L1 · \+30 min sem se postular — E-mail**

**Português (Brasil)**

`Assunto: A vaga em {localidade} está recebendo inscrições agora`

`Olá, {nome}!`

`A vaga em {localidade} ({turnos}) está recebendo inscrições agora. Quem se inscreve primeiro escolhe primeiro o horário de encuadre.`

`[Botão: Quero me candidatar] → {link_vaga}`

`Não tem interesse? [Link: Declinar] → {link_declinar}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: La vacante en {localidade} está recibiendo inscripciones ahora`

`¡Hola, {nome}!`

`La vacante en {localidade} ({turnos}) está recibiendo inscripciones ahora. Quien se inscribe primero elige primero su horario de encuadre.`

`[Botón: Quiero postularme] → {link_vaga}`

`¿No te interesa? [Link: Declinar] → {link_declinar}`

`Un abrazo,`

`Luz — EnLite Health`

### **C-L2 · \+2 h sem se postular: ainda tem interesse? — WhatsApp**

**Português (Brasil)**

`{nome}, a vaga em *{localidade}* ainda está aberta.`

`Você ainda tem interesse? Se sim, você poderia se inscrever para escolher seu horário de encuadre? {link_vaga}`

`[Sim, quero a vaga] [Declinar]`

**Español (Argentina)**

`{nome}, la vacante en *{localidade}* sigue abierta.`

`¿Todavía te interesa? Si es así, ¿podrías inscribirte para elegir tu horario de encuadre? {link_vaga}`

`[Sí, quiero la vacante] [Declinar]`

### **C-L2 · \+2 h sem se postular: ainda tem interesse? — E-mail**

**Português (Brasil)**

`Assunto: Você ainda tem interesse na vaga em {localidade}?`

`Olá, {nome}!`

`A vaga em {localidade} ainda está aberta. Se você ainda tem interesse, você poderia se inscrever para escolher seu horário de encuadre?`

`[Botão: Sim, quero a vaga] → {link_vaga}`

`Não tem interesse? [Link: Declinar] → {link_declinar}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: ¿Todavía te interesa la vacante en {localidade}?`

`¡Hola, {nome}!`

`La vacante en {localidade} sigue abierta. Si todavía te interesa, ¿podrías inscribirte para elegir tu horario de encuadre?`

`[Botón: Sí, quiero la vacante] → {link_vaga}`

`¿No te interesa? [Link: Declinar] → {link_declinar}`

`Un abrazo,`

`Luz — EnLite Health`

*Envio único. Depois do C-L2, o AT não recebe mais lembretes desta vaga: segue em Invitados até se postular, declinar ou a vaga fechar (C-E).*

### **C-E · \+4 h ou vaga preenchida (encerramento) — WhatsApp**

**Português (Brasil)**

`{nome}, encerramos as inscrições da vaga {codigo_vaga}. Seu cadastro continua ativo e você vai receber as próximas vagas da sua região.`

`Todas as vagas do dia: https://jobs.enlite.health/`

**Español (Argentina)**

`{nome}, cerramos las inscripciones de la vacante {codigo_vaga}. Tu registro sigue activo y vas a recibir las próximas vacantes de tu zona.`

`Todas las vacantes del día: https://jobs.enlite.health/`

### **C-E · \+4 h ou vaga preenchida (encerramento) — E-mail**

**Português (Brasil)**

`Assunto: Inscrições encerradas: vaga {codigo_vaga}`

`Olá, {nome}!`

`Encerramos as inscrições da vaga {codigo_vaga}. Seu cadastro continua ativo e você vai receber as próximas vagas da sua região.`

`[Botão: Ver todas as vagas do dia] → https://jobs.enlite.health/`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Inscripciones cerradas: vacante {codigo_vaga}`

`¡Hola, {nome}!`

`Cerramos las inscripciones de la vacante {codigo_vaga}. Tu registro sigue activo y vas a recibir las próximas vacantes de tu zona.`

`[Botón: Ver todas las vacantes del día] → https://jobs.enlite.health/`

`Un abrazo,`

`Luz — EnLite Health`

### **R · Resposta a "Declinar" — WhatsApp**

**Português (Brasil)**

`Obrigada por avisar, {nome}! Pode nos contar o motivo? Assim enviamos vagas mais certeiras.`

`1 - Horário`

`2 - Distância`

`3 - Perfil do paciente`

`4 - Outro`

**Español (Argentina)**

`¡Gracias por avisarnos, {nome}! ¿Nos contás el motivo? Así te enviamos vacantes más acertadas.`

`1 - Horario`

`2 - Distancia`

`3 - Perfil del paciente`

`4 - Otro`

### **R · Resposta a "Declinar" — E-mail**

**Português (Brasil)**

`Assunto: Obrigada por avisar, {nome}`

`Olá, {nome}!`

`Obrigada por avisar que não vai seguir com a vaga {codigo_vaga}. Pode nos contar o motivo? Assim enviamos vagas mais certeiras.`

`[Botão: Horário] [Botão: Distância] [Botão: Perfil do paciente] [Botão: Outro] → {link_motivo}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Gracias por avisarnos, {nome}`

`¡Hola, {nome}!`

`Gracias por avisarnos que no vas a seguir con la vacante {codigo_vaga}. ¿Nos contás el motivo? Así te enviamos vacantes más acertadas.`

`[Botón: Horario] [Botón: Distancia] [Botón: Perfil del paciente] [Botón: Otro] → {link_motivo}`

`Un abrazo,`

`Luz — EnLite Health`

*Depois: fim do contato desta vaga.*

## **Régua 02 · Cadastro pendente**

**No diagrama:** *Parte 1 · fase F3 Iniciados*

Gatilho: o AT se postulou, mas o cadastro está incompleto. Itens: celular verificado, título/certificado, anos de experiência, tipos de serviço, faixa etária, documentos.

Uma régua por AT, não por vaga: a pendência é do cadastro, então vale para todas as vagas. Se o AT está em 2 ou mais vagas, as mensagens listam todas ({lista\_vagas}). Se ele se postula a outra vaga com a régua já aberta, a vaga entra na lista, sem reiniciar a régua e sem mensagem nova. Quando resolve a pendência, todas as candidaturas seguem juntas.

### **T1 · Pendência identificada (imediato), variante 1 vaga — WhatsApp automático**

**Português (Brasil)**

`Oi, {nome}! Sua candidatura na vaga {codigo_vaga} está quase pronta, só falta:`

`👉 {item_pendente}`

`👉 {item_pendente}`

`Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}.`

`Assim que salvar, sua candidatura volta para a avaliação.`

`Precisa de ajuda? É só responder esta mensagem`

**Español (Argentina)**

`¡Hola, {nome}! Tu postulación a la vacante {codigo_vaga} está casi lista, solo falta:`

`👉 {item_pendente}`

`Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}.`

`Apenas guardes, tu postulación vuelve a evaluación.`

`¿Necesitás ayuda? Solo tenés que responder este mensaje`

### **T1 · Pendência identificada (imediato), variante 1 vaga — E-mail**

**Português (Brasil)**

`Assunto: Sua candidatura na vaga {codigo_vaga} está quase pronta`

`Olá, {nome}!`

`Sua candidatura na vaga {codigo_vaga} está quase pronta. Só falta: {item_pendente}.`

`Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}. Assim que salvar, sua candidatura volta para a avaliação.`

`[Botão: Completar meu cadastro] → https://app.enlite.health`

`Precisa de ajuda? É só responder este e-mail.`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Tu postulación a la vacante {codigo_vaga} está casi lista`

`¡Hola, {nome}!`

`Tu postulación a la vacante {codigo_vaga} está casi lista. Solo falta: {item_pendente}.`

`Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}. Apenas guardes, tu postulación vuelve a evaluación.`

`[Botón: Completar mi registro] → https://app.enlite.health`

`¿Necesitás ayuda? Solo tenés que responder este correo.`

`Un abrazo,`

`Luz — EnLite Health`

### **T1 · Pendência identificada (imediato), variante 2 ou mais vagas — WhatsApp automático**

**Português (Brasil)**

`Oi, {nome}! Você tem {n_vagas} candidaturas esperando um item do seu cadastro:`

`📍 {lista_vagas}`

`Falta só:`

`👉 {item_pendente}`

`Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}.`

`Assim que salvar, sua candidatura volta para a avaliação.`

`Precisa de ajuda? É só responder esta mensagem`

**Español (Argentina)**

`¡Hola, {nome}! Tenés {n_vagas} postulaciones esperando un dato de tu registro:`

`📍 {lista_vagas}`

`Solo falta:`

`👉 {item_pendente}`

`Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}.`

`Apenas guardes, tu postulación vuelve a evaluación.`

`¿Necesitás ayuda? Solo tenés que responder este mensaje`

### **T1 · Pendência identificada (imediato), variante 2 ou mais vagas — E-mail**

**Português (Brasil)**

`Assunto: {n_vagas} candidaturas esperando um item do seu cadastro`

`Olá, {nome}!`

`Você tem {n_vagas} candidaturas esperando um item do seu cadastro: {lista_vagas}.`

`Falta só: {item_pendente}.`

`Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}. Assim que salvar, suas candidaturas voltam para a avaliação.`

`[Botão: Completar meu cadastro] → https://app.enlite.health`

`Precisa de ajuda? É só responder este e-mail.`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: {n_vagas} postulaciones esperando un dato de tu registro`

`¡Hola, {nome}!`

`Tenés {n_vagas} postulaciones esperando un dato de tu registro: {lista_vagas}.`

`Solo falta: {item_pendente}.`

`Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}. Apenas guardes, tus postulaciones vuelven a evaluación.`

`[Botón: Completar mi registro] → https://app.enlite.health`

`¿Necesitás ayuda? Solo tenés que responder este correo.`

`Un abrazo,`

`Luz — EnLite Health`

### **T1b · \+30 min, lembrete de continuidade — WhatsApp automático**

**Português (Brasil)**

`{nome}, falta só {item_pendente} no seu cadastro para suas candidaturas seguirem.`

`Que tal continuar de onde parou?` 

`👉 {item_pendente}`

`Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}.`

`Assim que salvar, sua candidatura volta para a avaliação.`

`Precisa de ajuda? É só responder esta mensagem`

`Quanto antes terminar, antes você escolhe seu horário de encuadre.`

**Español (Argentina)**

`{nome}, solo falta {item_pendente} en tu registro para que tus postulaciones sigan.`

`Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}.`

`Apenas guardes, tu postulación vuelve a evaluación.`

`¿Necesitás ayuda? Solo tenés que responder este mensaje`

### **T1b · \+30 min, lembrete de continuidade — E-mail**

**Português (Brasil)**

`Assunto: Falta só {item_pendente} no seu cadastro`

`Olá, {nome}!`

`Falta só {item_pendente} no seu cadastro para suas candidaturas seguirem. Você continua de onde parou.`

`Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}. Quanto antes terminar, antes você escolhe seu horário de encuadre.`

`[Botão: Continuar meu cadastro] → https://app.enlite.health`

`Precisa de ajuda? É só responder este e-mail.`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Solo falta {item_pendente} en tu registro`

`¡Hola, {nome}!`

`Solo falta {item_pendente} en tu registro para que tus postulaciones sigan. Seguís desde donde lo dejaste.`

`Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}. Cuanto antes termines, antes elegís tu horario de encuadre.`

`[Botón: Seguir con mi registro] → https://app.enlite.health`

`¿Necesitás ayuda? Solo tenés que responder este correo.`

`Un abrazo,`

`Luz — EnLite Health`

### **T2 · \+4 h — WhatsApp do recrutador**

**Português (Brasil)**

`Oi, {nome}, aqui é {nome_recrutador}, da equipe de recrutamento da EnLite.`

`Vi que seu cadastro parou em {item_pendente}, e isso está segurando sua candidatura em: {lista_vagas}.`

`Consegue resolver hoje? Se estiver com alguma dificuldade, me conta aqui que eu te ajudo.`

**Español (Argentina)**

`Hola, {nome}, soy {nome_recrutador}, del equipo de reclutamiento de EnLite.`

`Vi que tu registro quedó frenado en {item_pendente}, y eso está demorando tu postulación en: {lista_vagas}.`

`¿Podés resolverlo hoy? Si tenés alguna dificultad, contame por acá y te ayudo.`

### **T2 · \+4 h — E-mail do recrutador**

**Português (Brasil)**

`Assunto: Posso te ajudar a concluir seu cadastro, {nome}?`

`Olá, {nome}! Aqui é {nome_recrutador}, da equipe de recrutamento da EnLite.`

`Vi que seu cadastro parou em {item_pendente}, e isso está segurando sua candidatura em: {lista_vagas}.`

`Consegue resolver hoje? Se estiver com alguma dificuldade, é só responder este e-mail que eu te ajudo.`

`[Botão: Completar meu cadastro] → https://app.enlite.health`

`Um abraço,`

`{nome_recrutador} — Recrutamento EnLite Health`

**Español (Argentina)**

`Asunto: ¿Te ayudo a completar tu registro, {nome}?`

`¡Hola, {nome}! Soy {nome_recrutador}, del equipo de reclutamiento de EnLite.`

`Vi que tu registro quedó frenado en {item_pendente}, y eso está demorando tu postulación en: {lista_vagas}.`

`¿Podés resolverlo hoy? Si tenés alguna dificultad, respondé este correo y te ayudo.`

`[Botón: Completar mi registro] → https://app.enlite.health`

`Un abrazo,`

`{nome_recrutador} — Reclutamiento EnLite Health`

*T3 · \+24 h: ligação do recrutador. Uma ligação por AT, cobrindo todas as vagas. Sem retorno em 24 h após a ligação → F.*

### **F · Encerramento: 24 h sem retorno após a ligação (T3), uma mensagem para todas as vagas — WhatsApp**

**Português (Brasil)**

`{nome}, como não conseguimos falar com você, encerramos sua candidatura em: {lista_vagas}.`

`Seu cadastro segue ativo. Quando completar {item_pendente}, você volta a receber vagas da sua região.`

**Español (Argentina)**

`{nome}, como no pudimos comunicarnos con vos, cerramos tu postulación en: {lista_vagas}.`

`Tu registro sigue activo. Cuando completes {item_pendente}, volvés a recibir vacantes de tu zona.`

### **F · Encerramento: 24 h sem retorno após a ligação (T3) — E-mail**

**Português (Brasil)**

`Assunto: Encerramos sua candidatura, mas seu cadastro segue ativo`

`Olá, {nome}!`

`Como não conseguimos falar com você, encerramos sua candidatura em: {lista_vagas}.`

`Seu cadastro segue ativo. Quando completar {item_pendente}, você volta a receber vagas da sua região.`

`[Botão: Completar meu cadastro] → https://app.enlite.health`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Cerramos tu postulación, pero tu registro sigue activo`

`¡Hola, {nome}!`

`Como no pudimos comunicarnos con vos, cerramos tu postulación en: {lista_vagas}.`

`Tu registro sigue activo. Cuando completes {item_pendente}, volvés a recibir vacantes de tu zona.`

`[Botón: Completar mi registro] → https://app.enlite.health`

`Un abrazo,`

`Luz — EnLite Health`

## **Régua 03 · Pré-screening (questionário)**

**No diagrama:** *Parte 1 · fases F4 Pre Screening e F5 Bloqueados*

Gatilho: o AT se postulou na vaga. O questionário (Talentum) tem lembretes até ser concluído; sem resposta em 48 h, o recrutador liga (Bloqueados).

### **P0 · Confirmação da postulação (T0) — WhatsApp**

**Português (Brasil)**

`Recebemos sua inscrição na vaga {codigo_vaga}, {nome}! 🎉`

`Próximo passo: responder um questionário rápido, de cerca de 10 minutos.`

`👉 Comece aqui: {link_prescreening}`

`Quem conclui primeiro entra primeiro na avaliação.`

**Español (Argentina)**

`¡Recibimos tu inscripción a la vacante {codigo_vaga}, {nome}! 🎉`

`Próximo paso: responder un cuestionario rápido, de unos 10 minutos.`

`👉 Empezá acá: {link_prescreening}`

`Quien termina primero entra primero en la evaluación.`

### **P0 · Confirmação da postulação (T0) — E-mail**

**Português (Brasil)**

`Assunto: Recebemos sua inscrição na vaga {codigo_vaga} 🎉`

`Olá, {nome}!`

`Recebemos sua inscrição na vaga {codigo_vaga}. O próximo passo é responder um questionário rápido, de cerca de 10 minutos.`

`Quem conclui primeiro entra primeiro na avaliação.`

`[Botão: Começar o questionário] → {link_prescreening}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Recibimos tu inscripción a la vacante {codigo_vaga} 🎉`

`¡Hola, {nome}!`

`Recibimos tu inscripción a la vacante {codigo_vaga}. El próximo paso es responder un cuestionario rápido, de unos 10 minutos.`

`Quien termina primero entra primero en la evaluación.`

`[Botón: Empezar el cuestionario] → {link_prescreening}`

`Un abrazo,`

`Luz — EnLite Health`

### **P-L1 · \+30 min, lembrete de continuidade — WhatsApp**

**Português (Brasil)**

`{nome}, falta pouco! Seu questionário da vaga {codigo_vaga} ficou pela metade.`

`Você continua exatamente de onde parou: {link_prescreening}`

**Español (Argentina)**

`¡{nome}, falta poco! Tu cuestionario de la vacante {codigo_vaga} quedó por la mitad.`

`Seguís exactamente desde donde lo dejaste: {link_prescreening}`

### **P-L1 · \+30 min, lembrete de continuidade — E-mail**

**Português (Brasil)**

`Assunto: Falta pouco! Seu questionário ficou pela metade`

`Olá, {nome}!`

`Seu questionário da vaga {codigo_vaga} ficou pela metade. Você continua exatamente de onde parou.`

`[Botão: Continuar o questionário] → {link_prescreening}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: ¡Falta poco! Tu cuestionario quedó por la mitad`

`¡Hola, {nome}!`

`Tu cuestionario de la vacante {codigo_vaga} quedó por la mitad. Seguís exactamente desde donde lo dejaste.`

`[Botón: Seguir con el cuestionario] → {link_prescreening}`

`Un abrazo,`

`Luz — EnLite Health`

### **P-L2 · \+3 h — WhatsApp**

**Português (Brasil)**

`Oi, {nome}! A vaga em *{localidade}* está recebendo candidaturas e só avaliamos quem conclui o questionário.`

`Leva poucos minutos: {link_prescreening}`

`Travou em alguma pergunta? Responda aqui que a gente ajuda.`

**Español (Argentina)**

`¡Hola, {nome}! La vacante en *{localidade}* está recibiendo postulaciones y solo evaluamos a quienes completan el cuestionario.`

`Lleva pocos minutos: {link_prescreening}`

`¿Te trabaste en alguna pregunta? Respondé acá y te ayudamos.`

### **P-L2 · \+3 h — E-mail**

**Português (Brasil)**

`Assunto: Só avaliamos quem conclui o questionário`

`Olá, {nome}!`

`A vaga em {localidade} está recebendo candidaturas e só avaliamos quem conclui o questionário. Leva poucos minutos.`

`[Botão: Concluir meu questionário] → {link_prescreening}`

`Travou em alguma pergunta? Responda este e-mail que a gente ajuda.`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Solo evaluamos a quienes completan el cuestionario`

`¡Hola, {nome}!`

`La vacante en {localidade} está recibiendo postulaciones y solo evaluamos a quienes completan el cuestionario. Lleva pocos minutos.`

`[Botón: Completar mi cuestionario] → {link_prescreening}`

`¿Te trabaste en alguna pregunta? Respondé este correo y te ayudamos.`

`Un abrazo,`

`Luz — EnLite Health`

### **P-L3 · \+24 h, variante A (só falta o questionário) — WhatsApp**

**Português (Brasil)**

`{nome}, sua candidatura para *{localidade}* continua aberta, mas precisamos que você finalize o questionário para seguir.`

`👉 {link_prescreening}`

**Español (Argentina)**

`{nome}, tu postulación para *{localidade}* sigue abierta, pero necesitamos que termines el cuestionario para avanzar.`

`👉 {link_prescreening}`

### **P-L3 · \+24 h, variante B (falta documento) — WhatsApp**

**Português (Brasil)**

`{nome}, para concluir sua candidatura falta enviar:`

`👉 {item_pendente}`

`Você poderia enviar em https://app.enlite.health?`

`Se o documento demora para sair (como o certificado de antecedentes), responda com a data prevista que mantemos sua candidatura ativa.`

**Español (Argentina)**

`{nome}, para completar tu postulación falta subir:`

`👉 {item_pendente}`

`¿Podrías subirlo en https://app.enlite.health?`

`Si el documento tarda en salir (como el certificado de antecedentes), respondé con la fecha prevista y mantenemos tu postulación activa.`

*Se o AT já tem a Régua 02 aberta, esta variante não sai: a pendência já está sendo tratada lá, numa mensagem só para todas as vagas.*

### **P-L3 · \+24 h — E-mail (reforço)**

**Português (Brasil)**

`Assunto: Sua candidatura na EnLite está quase pronta`

`Olá, {nome}!`

`Você se candidatou à vaga {codigo_vaga} em {localidade}, mas ainda falta concluir o questionário de pré-seleção. Leva cerca de 10 minutos e você continua de onde parou.`

`[Botão: Concluir meu questionário] → {link_prescreening}`

`Se estiver faltando algum documento, você poderia enviar pelo portal https://app.enlite.health ou responder este e-mail com a data prevista?`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Tu postulación en EnLite está casi lista`

`¡Hola, {nome}!`

`Te postulaste a la vacante {codigo_vaga} en {localidade}, pero todavía falta completar el cuestionario de preselección. Lleva unos 10 minutos y seguís desde donde lo dejaste.`

`[Botón: Completar mi cuestionario] → {link_prescreening}`

`Si te falta algún documento, ¿podrías subirlo en el portal https://app.enlite.health o responder este correo con la fecha prevista?`

`Un abrazo,`

`Luz — EnLite Health`

### **P-L4 · \+72 h (último aviso) — WhatsApp**

**Português (Brasil)**

`Último aviso, {nome}: sua candidatura na vaga {codigo_vaga} será encerrada amanhã se o questionário não for concluído.`

`Você poderia finalizar aqui? {link_prescreening}`

**Español (Argentina)**

`Último aviso, {nome}: tu postulación a la vacante {codigo_vaga} se cierra mañana si no completás el cuestionario.`

`¿Podrías terminarlo acá? {link_prescreening}`

### **P-L4 · \+72 h (último aviso) — E-mail**

**Português (Brasil)**

`Assunto: Último aviso: sua candidatura na vaga {codigo_vaga}`

`Olá, {nome}!`

`Sua candidatura na vaga {codigo_vaga} será encerrada amanhã se o questionário não for concluído. Você poderia finalizar hoje?`

`[Botão: Finalizar meu questionário] → {link_prescreening}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Último aviso: tu postulación a la vacante {codigo_vaga}`

`¡Hola, {nome}!`

`Tu postulación a la vacante {codigo_vaga} se cierra mañana si no completás el cuestionario. ¿Podrías terminarlo hoy?`

`[Botón: Terminar mi cuestionario] → {link_prescreening}`

`Un abrazo,`

`Luz — EnLite Health`

### **P-E · \+4 dias (encerramento) — WhatsApp**

**Português (Brasil)**

`{nome}, encerramos sua candidatura na vaga {codigo_vaga}. Seu cadastro segue ativo e você pode se candidatar a outras vagas quando quiser:`

`https://jobs.enlite.health/`

**Español (Argentina)**

`{nome}, cerramos tu postulación a la vacante {codigo_vaga}. Tu registro sigue activo y podés postularte a otras vacantes cuando quieras:`

`https://jobs.enlite.health/`

### **P-E · \+4 dias (encerramento) — E-mail**

**Português (Brasil)**

`Assunto: Encerramos sua candidatura na vaga {codigo_vaga}`

`Olá, {nome}!`

`Encerramos sua candidatura na vaga {codigo_vaga}. Seu cadastro segue ativo e você pode se candidatar a outras vagas quando quiser.`

`[Botão: Ver vagas abertas] → https://jobs.enlite.health/`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Cerramos tu postulación a la vacante {codigo_vaga}`

`¡Hola, {nome}!`

`Cerramos tu postulación a la vacante {codigo_vaga}. Tu registro sigue activo y podés postularte a otras vacantes cuando quieras.`

`[Botón: Ver vacantes abiertas] → https://jobs.enlite.health/`

`Un abrazo,`

`Luz — EnLite Health`

### **OK · Pré-screening concluído — WhatsApp**

**Português (Brasil)**

`Pronto, {nome}! Recebemos seu questionário da vaga {codigo_vaga}. ✅`

`Nossa equipe avalia hoje mesmo e te responde por aqui.`

**Español (Argentina)**

`¡Listo, {nome}! Recibimos tu cuestionario de la vacante {codigo_vaga}. ✅`

`Nuestro equipo lo evalúa hoy mismo y te responde por acá.`

### **OK · Pré-screening concluído — E-mail**

**Português (Brasil)**

`Assunto: Recebemos seu questionário ✅`

`Olá, {nome}!`

`Recebemos seu questionário da vaga {codigo_vaga}. Nossa equipe avalia hoje mesmo e te responde pelo WhatsApp e por e-mail.`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Recibimos tu cuestionario ✅`

`¡Hola, {nome}!`

`Recibimos tu cuestionario de la vacante {codigo_vaga}. Nuestro equipo lo evalúa hoy mismo y te responde por WhatsApp y por correo.`

`Un abrazo,`

`Luz — EnLite Health`

## **Régua 04 · Avaliação e encuadre**

**No diagrama:** *Parte 1 · fase F6 Completado*

Gatilho: o pré-screening foi concluído (mensagem OK).

O encuadre é agendado: o AT aprovado escolhe 1 de 3 horários (S2), recebe a confirmação (S3), os lembretes antes da reunião (S4) e, se não comparecer, a oferta de um novo horário (S4b).

### **S0 · Em avaliação — WhatsApp**

**Português (Brasil)**

`{nome}, sua candidatura da vaga {codigo_vaga} está completa! ✅`

`Hoje mesmo nossa equipe avalia seu perfil e sua disponibilidade, e te responde por aqui.`

**Español (Argentina)**

`¡{nome}, tu postulación a la vacante {codigo_vaga} está completa! ✅`

`Hoy mismo nuestro equipo evalúa tu perfil y tu disponibilidad, y te responde por acá.`

### **S0 · Em avaliação — E-mail**

**Português (Brasil)**

`Assunto: Sua candidatura está completa ✅`

`Olá, {nome}!`

`Sua candidatura da vaga {codigo_vaga} está completa. Hoje mesmo nossa equipe avalia seu perfil e sua disponibilidade, e te responde pelo WhatsApp e por e-mail.`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Tu postulación está completa ✅`

`¡Hola, {nome}!`

`Tu postulación a la vacante {codigo_vaga} está completa. Hoy mismo nuestro equipo evalúa tu perfil y tu disponibilidad, y te responde por WhatsApp y por correo.`

`Un abrazo,`

`Luz — EnLite Health`

### **S2 · Convite para o encuadre (titular) — WhatsApp**

**Português (Brasil)**

`Oi, aqui é a Luz, com uma boa notícia`

`Parabéns, {nome}! Seu perfil foi pré-selecionado para o caso {codigo_caso}`

`Vamos agendar a entrevista de encuadre terapêutico? Ela é online, pelo Google Meet, e dura cerca de {duracao} minutos.`

`Qual destes horários fica melhor para você?`

`1 - {data_1}, {dia_1}, {hora_1}`

`2 - {data_2}, {dia_2}, {hora_2}`

`3 - {data_3}, {dia_3}, {hora_3}`

`É só responder com o número da opção. Aguardamos sua escolha`

**Español (Argentina)**

`Hola, soy Luz y te traigo una buena noticia`

`¡Felicitaciones, {nome}! Tu perfil quedó preseleccionado para el caso {codigo_caso}`

`¿Agendamos la entrevista de encuadre terapéutico? Es online, por Google Meet, y dura unos {duracao} minutos.`

`¿Cuál de estos horarios te queda mejor?`

`1 - {data_1}, {dia_1}, {hora_1}`

`2 - {data_2}, {dia_2}, {hora_2}`

`3 - {data_3}, {dia_3}, {hora_3}`

`Solo tenés que responder con el número de la opción. Esperamos tu elección`

### **S2 · Convite para o encuadre — E-mail com o mesmo conteúdo**

**Português (Brasil)**

`Assunto: Parabéns! Vamos agendar seu encuadre terapêutico – caso {codigo_caso}`

`Olá, {nome}!`

`Seu perfil foi pré-selecionado para o caso {codigo_caso}, em {localidade}. O próximo passo é a entrevista de encuadre terapêutico, online pelo Google Meet. Nela você conhece o caso e a equipe clínica.`

`Qual horário fica melhor para você? {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}`

`[Botão: Escolher meu horário] → {link_agendamento}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: ¡Felicitaciones! Agendemos tu encuadre terapéutico – caso {codigo_caso}`

`¡Hola, {nome}!`

`Tu perfil quedó preseleccionado para el caso {codigo_caso}, en {localidade}. El próximo paso es la entrevista de encuadre terapéutico, online por Google Meet. Ahí conocés el caso y al equipo clínico.`

`¿Qué horario te queda mejor? {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}`

`[Botón: Elegir mi horario] → {link_agendamento}`

`Un abrazo,`

`Luz — EnLite Health`

### **S2r · Lembrete para escolher horário — WhatsApp**

**Português (Brasil)**

`{nome}, ainda não recebemos sua escolha de horário para o encuadre do caso {codigo_caso}.`

`Você poderia responder 1, 2 ou 3? Se nenhum horário servir, me conte quando você pode`

**Español (Argentina)**

`{nome}, todavía no recibimos tu elección de horario para el encuadre del caso {codigo_caso}.`

`¿Podrías responder 1, 2 o 3? Si ningún horario te sirve, contame cuándo podés`

### **S2r · Lembrete para escolher horário — E-mail**

**Português (Brasil)**

`Assunto: Falta escolher seu horário de encuadre — caso {codigo_caso}`

`Olá, {nome}!`

`Ainda não recebemos sua escolha de horário para o encuadre do caso {codigo_caso}.`

`Opções: {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}`

`[Botão: Escolher meu horário] → {link_agendamento}`

`Se nenhum horário servir, responda este e-mail contando quando você pode.`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Falta elegir tu horario de encuadre — caso {codigo_caso}`

`¡Hola, {nome}!`

`Todavía no recibimos tu elección de horario para el encuadre del caso {codigo_caso}.`

`Opciones: {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}`

`[Botón: Elegir mi horario] → {link_agendamento}`

`Si ningún horario te sirve, respondé este correo contándonos cuándo podés.`

`Un abrazo,`

`Luz — EnLite Health`

### **S3 · Confirmação do encuadre — WhatsApp**

**Português (Brasil)**

`Confirmado, {nome}! ✅`

`Encuadre do caso {codigo_caso}: ⏰ {data}, {hora}`

`Link: {link_meet}`

`Você poderia entrar 5 minutos antes, com câmera e em um lugar tranquilo?`

**Español (Argentina)**

`¡Confirmado, {nome}! ✅`

`Encuadre del caso {codigo_caso}: ⏰ {data}, {hora}`

`Link: {link_meet}`

`¿Podrías entrar 5 minutos antes, con cámara y en un lugar tranquilo?`

### **S3 · Confirmação do encuadre — E-mail**

**Português (Brasil)**

`Assunto: Encuadre confirmado ✅ {data}, {hora} — caso {codigo_caso}`

`Olá, {nome}!`

`Seu encuadre do caso {codigo_caso} está confirmado para {data}, às {hora}, pelo Google Meet.`

`[Botão: Entrar no encuadre] → {link_meet}`

`Você poderia entrar 5 minutos antes, com câmera e em um lugar tranquilo?`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Encuadre confirmado ✅ {data}, {hora} — caso {codigo_caso}`

`¡Hola, {nome}!`

`Tu encuadre del caso {codigo_caso} está confirmado para el {data}, a las {hora}, por Google Meet.`

`[Botón: Entrar al encuadre] → {link_meet}`

`¿Podrías entrar 5 minutos antes, con cámara y en un lugar tranquilo?`

`Un abrazo,`

`Luz — EnLite Health`

### **S4 · Lembrete 24 h antes (só se o encuadre foi marcado com mais de 24 h) — WhatsApp**

**Português (Brasil)**

`{nome}, amanhã às {hora} é o seu encuadre do caso {codigo_caso}.`

`Link: {link_meet}`

`Algum imprevisto? Responda aqui que reagendamos.`

**Español (Argentina)**

`{nome}, mañana a las {hora} es tu encuadre del caso {codigo_caso}.`

`Link: {link_meet}`

`¿Tuviste algún imprevisto? Respondé acá y lo reprogramamos.`

### **S4 · Lembrete 24 h antes — E-mail**

**Português (Brasil)**

`Assunto: Amanhã às {hora}: seu encuadre do caso {codigo_caso}`

`Olá, {nome}!`

`Amanhã às {hora} é o seu encuadre do caso {codigo_caso}.`

`[Botão: Entrar no encuadre] → {link_meet}`

`Algum imprevisto? Responda este e-mail que reagendamos.`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: Mañana a las {hora}: tu encuadre del caso {codigo_caso}`

`¡Hola, {nome}!`

`Mañana a las {hora} es tu encuadre del caso {codigo_caso}.`

`[Botón: Entrar al encuadre] → {link_meet}`

`¿Tuviste algún imprevisto? Respondé este correo y lo reprogramamos.`

`Un abrazo,`

`Luz — EnLite Health`

### **S4 · Lembrete 15 min antes — WhatsApp**

**Português (Brasil)**

`⏰ {nome}, seu encuadre começa em 15 minutos, às {hora}: {link_meet}`

`Você poderia entrar com câmera e em um lugar tranquilo?`

**Español (Argentina)**

`⏰ {nome}, tu encuadre empieza en 15 minutos, a las {hora}: {link_meet}`

`¿Podrías entrar con cámara y en un lugar tranquilo?`

### **S4 · Lembrete 15 min antes — E-mail**

**Português (Brasil)**

`Assunto: ⏰ Seu encuadre começa em 15 minutos`

`Olá, {nome}!`

`Seu encuadre do caso {codigo_caso} começa em 15 minutos, às {hora}. Você poderia entrar com câmera e em um lugar tranquilo?`

`[Botão: Entrar no encuadre] → {link_meet}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: ⏰ Tu encuadre empieza en 15 minutos`

`¡Hola, {nome}!`

`Tu encuadre del caso {codigo_caso} empieza en 15 minutos, a las {hora}. ¿Podrías entrar con cámara y en un lugar tranquilo?`

`[Botón: Entrar al encuadre] → {link_meet}`

`Un abrazo,`

`Luz — EnLite Health`

### **S4b · Não compareceu ao encuadre: reagendar — WhatsApp**

**Português (Brasil)**

`{nome}, vimos que você não conseguiu entrar no encuadre de hoje. Imprevistos acontecem`

`Vamos marcar um novo horário? Qual destas opções fica melhor para você?`

`1 - {data_1}, {dia_1}, {hora_1}`

`2 - {data_2}, {dia_2}, {hora_2}`

`3 - {data_3}, {dia_3}, {hora_3}`

`Responda com o número da opção ou [Não tenho mais interesse].`

**Español (Argentina)**

`{nome}, vimos que no pudiste entrar al encuadre de hoy. Los imprevistos pasan`

`¿Agendamos un nuevo horario? ¿Cuál de estas opciones te queda mejor?`

`1 - {data_1}, {dia_1}, {hora_1}`

`2 - {data_2}, {dia_2}, {hora_2}`

`3 - {data_3}, {dia_3}, {hora_3}`

`Respondé con el número de la opción o [Ya no me interesa].`

### **S4b · Não compareceu ao encuadre: reagendar — E-mail**

**Português (Brasil)**

`Assunto: Vamos marcar um novo horário para o seu encuadre?`

`Olá, {nome}!`

`Vimos que você não conseguiu entrar no encuadre de hoje. Imprevistos acontecem. Vamos marcar um novo horário?`

`Opções: {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}`

`[Botão: Escolher novo horário] → {link_agendamento}`

`Não tem mais interesse? [Link: Não tenho mais interesse] → {link_declinar}`

`Um abraço,`

`Luz — EnLite Health`

**Español (Argentina)**

`Asunto: ¿Agendamos un nuevo horario para tu encuadre?`

`¡Hola, {nome}!`

`Vimos que no pudiste entrar al encuadre de hoy. Los imprevistos pasan. ¿Agendamos un nuevo horario?`

`Opciones: {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}`

`[Botón: Elegir nuevo horario] → {link_agendamento}`

`¿Ya no te interesa? [Link: Ya no me interesa] → {link_declinar}`

`Un abrazo,`

`Luz — EnLite Health`

*Escolheu → S3 (confirmação) e S4 (lembretes). Sem resposta em 24 h ou sem interesse → fim da candidatura.*

