# Backoffice EnLite

Painel web da equipe interna da Enlite (rotas `/admin`): gerir prestadores, vagas, pacientes, encuadres, mensagens de WhatsApp, horas e acessos.

Este arquivo é o mapa do produto. Ele vai inteiro no pedido de quem planeja os cards. O detalhe mora nas áreas, listadas no fim: leia só a área que o card toca.

## Para quem

Para a equipe interna: coordenação, recrutamento, admissão e gestão. O mesmo aplicativo web também serve o portal do prestador e páginas públicas (vaga, pré-seleção, formulário de admissão); elas ficam fora de `/admin` e fora deste mapa.

## Como o acesso funciona

- O painel não decide por cargo. Cada pessoa recebe do servidor uma lista de permissões no formato `recurso:ação`.
- O item de menu só aparece para quem tem alguma permissão da tela. Dentro da tela, botão e aba também somem sem a permissão.
- Uma tela pode estar desligada num país.
- Quais permissões cada grupo real tem é dado do banco e não está no código. Este mapa não diz "a coordenação vê X".

## O que saber antes de planejar um card

1. **Tela nova ou ação nova pede permissão.** O card diz qual permissão a tela exige e o que vê quem não a tem.
2. **Texto de tela sai em espanhol e em português.** Texto fixo no código é defeito.
3. **Várias telas disparam efeito fora do painel**: enviar WhatsApp, publicar vaga no Talentum, gravar no Ana Care. Card que toca nelas diz como é testado sem o canal real.
4. **A ficha do paciente guarda dado de saúde.** Card não leva dado de pessoa nem texto clínico, só nome de tela e de campo.
5. **A vaga nasce do serviço contratado do paciente.** A criação manual de vaga foi fechada.
6. **Parte das telas é só "Próximamente"**: abas Financiero e Historial do prestador, cartões Supervisión e Reportes de Atendimientos do paciente.

## Áreas

<!-- indice: gerado por `card-agente.py produto`; não edite -->
- **Usuários e acessos** (`areas/acessos/AREA.md`): Quem entra no painel e o que cada grupo pode.
- **Encuadres e entrevistas** (`areas/encuadres/AREA.md`): Eventos de encuadre, quem entrevista e a reunião de apresentação.
- **Gestão** (`areas/gestao/AREA.md`): Números da operação, mapa e custos.
- **IA** (`areas/ia/AREA.md`): O que a IA pede ao time e os textos que ela usa.
- **Mensagens de WhatsApp** (`areas/mensagens/AREA.md`): Quais mensagens existem, em que estado estão na Meta e quando saem.
- **Pacientes** (`areas/pacientes/AREA.md`): Cadastro, estado e ficha do paciente, com os catálogos que a ficha usa.
- **Presença e horas** (`areas/presenca-e-horas/AREA.md`): Conferir o ponto e as horas trabalhadas.
- **Prestadores** (`areas/prestadores/AREA.md`): Consultar, validar e organizar os prestadores.
- **Vagas** (`areas/vagas/AREA.md`): Acompanhar cada vaga, do rascunho à publicação, e convidar prestadores.
<!-- fim do indice -->

## Outros documentos

- `vizinhos.md`: de quem o painel depende.
- `decisoes/`: decisões de produto, uma por arquivo.
- `arquivo/`: documentos que cumpriram o papel. Não são lidos para decidir.
