# Vizinhos do backoffice EnLite

De quem o painel depende. Conferido em 19/12/2026, sobre o commit `980f1ad09`.

## De quem depende

- **`worker-functions`**: a API principal. Quase toda tela lê e grava por ela, e é ela que fala com Talentum, Ana Care, Axonico, Meta e Twilio.
- **Firebase**: login com Google ou e-mail.
- **`backoffice-bff`**: troca o login por sessão; usado na pré-seleção.
- **`assistants-service`**: o chat dos assistentes, chamado direto do navegador.
- **Google Maps**: mapa e sugestão de endereço.
- **Tactiq**: vínculo da conta de quem entrevista.
- **Microsoft Clarity**: análise de uso das telas.

## Quem depende do painel

- A equipe interna. Nenhum outro sistema consome o painel.

## O que o painel não usa

- **EnLite UI Kit** (`enlite-ui-kit`): a biblioteca é Android. O painel é React e tem os próprios componentes.

## O que isso muda para quem planeja

- Card que precisa de dado ou regra nova depende de `worker-functions`: são duas mudanças, e a do servidor vem antes.
- Neste repositório, mudança que entra na `main` vai para produção. Card daqui é pequeno e sai um por vez.
