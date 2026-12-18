// Régua 02 · Cadastro pendente. Texto de specs/123-regua-de-comunicacao/fonte/regua-de-comunicacao.md.
// SUP-39: os dois idiomas têm a mensagem completa da fonte, sem as falhas da cópia (T1 pt repetia `👉 {item_pendente}`;
// T1b es não tinha 3 linhas). O resto é literal da fonte.
import type { RawBlock } from './reguaCatalogTypes';

export const R02_BLOCKS: RawBlock[] = [
  {
    stepCode: 'T1', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}! Sua candidatura na vaga {codigo_vaga} está quase pronta, só falta:',
        '👉 {item_pendente}',
        'Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}.',
        'Assim que salvar, sua candidatura volta para a avaliação.',
        'Precisa de ajuda? É só responder esta mensagem',
      ],
    },
    'es-AR': {
      lines: [
        '¡Hola, {nome}! Tu postulación a la vacante {codigo_vaga} está casi lista, solo falta:',
        '👉 {item_pendente}',
        'Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}.',
        'Apenas guardes, tu postulación vuelve a evaluación.',
        '¿Necesitás ayuda? Solo tenés que responder este mensaje',
      ],
    },
  },
  {
    stepCode: 'T1', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Sua candidatura na vaga {codigo_vaga} está quase pronta',
      lines: [
        'Olá, {nome}!',
        'Sua candidatura na vaga {codigo_vaga} está quase pronta. Só falta: {item_pendente}.',
        'Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}. Assim que salvar, sua candidatura volta para a avaliação.',
        '[Botão: Completar meu cadastro] → https://app.enlite.health',
        'Precisa de ajuda? É só responder este e-mail.',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Tu postulación a la vacante {codigo_vaga} está casi lista',
      lines: [
        '¡Hola, {nome}!',
        'Tu postulación a la vacante {codigo_vaga} está casi lista. Solo falta: {item_pendente}.',
        'Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}. Apenas guardes, tu postulación vuelve a evaluación.',
        '[Botón: Completar mi registro] → https://app.enlite.health',
        '¿Necesitás ayuda? Solo tenés que responder este correo.',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'T1', medium: 'WHATSAPP', variant: 'MULTI',
    'pt-BR': {
      lines: [
        'Oi, {nome}! Você tem {n_vagas} candidaturas esperando um item do seu cadastro:',
        '📍 {lista_vagas}',
        'Falta só:',
        '👉 {item_pendente}',
        'Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}.',
        'Assim que salvar, sua candidatura volta para a avaliação.',
        'Precisa de ajuda? É só responder esta mensagem',
      ],
    },
    'es-AR': {
      lines: [
        '¡Hola, {nome}! Tenés {n_vagas} postulaciones esperando un dato de tu registro:',
        '📍 {lista_vagas}',
        'Solo falta:',
        '👉 {item_pendente}',
        'Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}.',
        'Apenas guardes, tu postulación vuelve a evaluación.',
        '¿Necesitás ayuda? Solo tenés que responder este mensaje',
      ],
    },
  },
  {
    stepCode: 'T1', medium: 'EMAIL', variant: 'MULTI',
    'pt-BR': {
      subject: '{n_vagas} candidaturas esperando um item do seu cadastro',
      lines: [
        'Olá, {nome}!',
        'Você tem {n_vagas} candidaturas esperando um item do seu cadastro: {lista_vagas}.',
        'Falta só: {item_pendente}.',
        'Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}. Assim que salvar, suas candidaturas voltam para a avaliação.',
        '[Botão: Completar meu cadastro] → https://app.enlite.health',
        'Precisa de ajuda? É só responder este e-mail.',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: '{n_vagas} postulaciones esperando un dato de tu registro',
      lines: [
        '¡Hola, {nome}!',
        'Tenés {n_vagas} postulaciones esperando un dato de tu registro: {lista_vagas}.',
        'Solo falta: {item_pendente}.',
        'Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}. Apenas guardes, tus postulaciones vuelven a evaluación.',
        '[Botón: Completar mi registro] → https://app.enlite.health',
        '¿Necesitás ayuda? Solo tenés que responder este correo.',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'T1B', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, falta só {item_pendente} no seu cadastro para suas candidaturas seguirem.',
        'Que tal continuar de onde parou?',
        '👉 {item_pendente}',
        'Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}.',
        'Assim que salvar, sua candidatura volta para a avaliação.',
        'Precisa de ajuda? É só responder esta mensagem',
        'Quanto antes terminar, antes você escolhe seu horário de encuadre.',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, solo falta {item_pendente} en tu registro para que tus postulaciones sigan.',
        '¿Qué tal si seguís desde donde lo dejaste?',
        '👉 {item_pendente}',
        'Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}.',
        'Apenas guardes, tu postulación vuelve a evaluación.',
        '¿Necesitás ayuda? Solo tenés que responder este mensaje',
        'Cuanto antes termines, antes elegís tu horario de encuadre.',
      ],
    },
  },
  {
    stepCode: 'T1B', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Falta só {item_pendente} no seu cadastro',
      lines: [
        'Olá, {nome}!',
        'Falta só {item_pendente} no seu cadastro para suas candidaturas seguirem. Você continua de onde parou.',
        'Entre em https://app.enlite.health > Meu perfil > {secao} e preencha {item_pendente}. Quanto antes terminar, antes você escolhe seu horário de encuadre.',
        '[Botão: Continuar meu cadastro] → https://app.enlite.health',
        'Precisa de ajuda? É só responder este e-mail.',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Solo falta {item_pendente} en tu registro',
      lines: [
        '¡Hola, {nome}!',
        'Solo falta {item_pendente} en tu registro para que tus postulaciones sigan. Seguís desde donde lo dejaste.',
        'Entrá en https://app.enlite.health > Mi perfil > {secao} y completá {item_pendente}. Cuanto antes termines, antes elegís tu horario de encuadre.',
        '[Botón: Seguir con mi registro] → https://app.enlite.health',
        '¿Necesitás ayuda? Solo tenés que responder este correo.',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'T2', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, aqui é {nome_recrutador}, da equipe de recrutamento da EnLite.',
        'Vi que seu cadastro parou em {item_pendente}, e isso está segurando sua candidatura em: {lista_vagas}.',
        'Consegue resolver hoje? Se estiver com alguma dificuldade, me conta aqui que eu te ajudo.',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, soy {nome_recrutador}, del equipo de reclutamiento de EnLite.',
        'Vi que tu registro quedó frenado en {item_pendente}, y eso está demorando tu postulación en: {lista_vagas}.',
        '¿Podés resolverlo hoy? Si tenés alguna dificultad, contame por acá y te ayudo.',
      ],
    },
  },
  {
    stepCode: 'T2', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Posso te ajudar a concluir seu cadastro, {nome}?',
      lines: [
        'Olá, {nome}! Aqui é {nome_recrutador}, da equipe de recrutamento da EnLite.',
        'Vi que seu cadastro parou em {item_pendente}, e isso está segurando sua candidatura em: {lista_vagas}.',
        'Consegue resolver hoje? Se estiver com alguma dificuldade, é só responder este e-mail que eu te ajudo.',
        '[Botão: Completar meu cadastro] → https://app.enlite.health',
        'Um abraço,',
        '{nome_recrutador} — Recrutamento EnLite Health',
      ],
    },
    'es-AR': {
      subject: '¿Te ayudo a completar tu registro, {nome}?',
      lines: [
        '¡Hola, {nome}! Soy {nome_recrutador}, del equipo de reclutamiento de EnLite.',
        'Vi que tu registro quedó frenado en {item_pendente}, y eso está demorando tu postulación en: {lista_vagas}.',
        '¿Podés resolverlo hoy? Si tenés alguna dificultad, respondé este correo y te ayudo.',
        '[Botón: Completar mi registro] → https://app.enlite.health',
        'Un abrazo,',
        '{nome_recrutador} — Reclutamiento EnLite Health',
      ],
    },
  },
  {
    stepCode: 'F', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, como não conseguimos falar com você, encerramos sua candidatura em: {lista_vagas}.',
        'Seu cadastro segue ativo. Quando completar {item_pendente}, você volta a receber vagas da sua região.',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, como no pudimos comunicarnos con vos, cerramos tu postulación en: {lista_vagas}.',
        'Tu registro sigue activo. Cuando completes {item_pendente}, volvés a recibir vacantes de tu zona.',
      ],
    },
  },
  {
    stepCode: 'F', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Encerramos sua candidatura, mas seu cadastro segue ativo',
      lines: [
        'Olá, {nome}!',
        'Como não conseguimos falar com você, encerramos sua candidatura em: {lista_vagas}.',
        'Seu cadastro segue ativo. Quando completar {item_pendente}, você volta a receber vagas da sua região.',
        '[Botão: Completar meu cadastro] → https://app.enlite.health',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Cerramos tu postulación, pero tu registro sigue activo',
      lines: [
        '¡Hola, {nome}!',
        'Como no pudimos comunicarnos con vos, cerramos tu postulación en: {lista_vagas}.',
        'Tu registro sigue activo. Cuando completes {item_pendente}, volvés a recibir vacantes de tu zona.',
        '[Botón: Completar mi registro] → https://app.enlite.health',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
];
