// Régua 03 · Pré-screening. Texto COPIADO de specs/123-regua-de-comunicacao/fonte/regua-de-comunicacao.md — não reescrever.
// O teste reguaTemplateCatalog.r03r04.test.ts compara cada bloco com tests/fixtures/regua-fonte.md.
// Nenhum bloco WhatsApp desta régua tem botão na fonte (link no texto; escolha de horário por número): buttons fica vazio.
import type { RawBlock } from './reguaCatalogTypes';

export const R03_BLOCKS: RawBlock[] = [
  {
    stepCode: 'P0', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Recebemos sua inscrição na vaga {codigo_vaga}, {nome}! 🎉',
        'Próximo passo: responder um questionário rápido, de cerca de 10 minutos.',
        '👉 Comece aqui: {link_prescreening}',
        'Quem conclui primeiro entra primeiro na avaliação.',
      ],
    },
    'es-AR': {
      lines: [
        '¡Recibimos tu inscripción a la vacante {codigo_vaga}, {nome}! 🎉',
        'Próximo paso: responder un cuestionario rápido, de unos 10 minutos.',
        '👉 Empezá acá: {link_prescreening}',
        'Quien termina primero entra primero en la evaluación.',
      ],
    },
  },
  {
    stepCode: 'P0', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Recebemos sua inscrição na vaga {codigo_vaga} 🎉',
      lines: [
        'Olá, {nome}!',
        'Recebemos sua inscrição na vaga {codigo_vaga}. O próximo passo é responder um questionário rápido, de cerca de 10 minutos.',
        'Quem conclui primeiro entra primeiro na avaliação.',
        '[Botão: Começar o questionário] → {link_prescreening}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Recibimos tu inscripción a la vacante {codigo_vaga} 🎉',
      lines: [
        '¡Hola, {nome}!',
        'Recibimos tu inscripción a la vacante {codigo_vaga}. El próximo paso es responder un cuestionario rápido, de unos 10 minutos.',
        'Quien termina primero entra primero en la evaluación.',
        '[Botón: Empezar el cuestionario] → {link_prescreening}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  // Spec 137 §9.3: two or more pending questionnaires. Approved text, not in the source document; no emoji.
  {
    stepCode: 'P0', medium: 'WHATSAPP', variant: 'MULTI',
    'pt-BR': {
      lines: [
        'Recebemos sua inscrição, {nome}! Você tem {n_vagas} questionários pendentes.',
        'Próximo passo: responder o da vaga {codigo_vaga}, de cerca de 10 minutos.',
        'Comece aqui: {link_prescreening}',
        'Quando você terminar, enviamos o próximo.',
      ],
    },
    'es-AR': {
      lines: [
        '¡Recibimos tu inscripción, {nome}! Tenés {n_vagas} cuestionarios pendientes.',
        'Próximo paso: responder el de la vacante {codigo_vaga}, de unos 10 minutos.',
        'Empezá acá: {link_prescreening}',
        'Cuando lo termines, te mandamos el siguiente.',
      ],
    },
  },
  {
    stepCode: 'P0', medium: 'EMAIL', variant: 'MULTI',
    'pt-BR': {
      subject: 'Você tem {n_vagas} questionários pendentes',
      lines: [
        'Olá, {nome}!',
        'Recebemos sua inscrição. Você tem {n_vagas} questionários pendentes. O próximo passo é responder o da vaga {codigo_vaga}, de cerca de 10 minutos.',
        'Quando você terminar, enviamos o próximo.',
        '[Botão: Começar o questionário] → {link_prescreening}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Tenés {n_vagas} cuestionarios pendientes',
      lines: [
        '¡Hola, {nome}!',
        'Recibimos tu inscripción. Tenés {n_vagas} cuestionarios pendientes. El próximo paso es responder el de la vacante {codigo_vaga}, de unos 10 minutos.',
        'Cuando lo termines, te mandamos el siguiente.',
        '[Botón: Empezar el cuestionario] → {link_prescreening}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'P_L1', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, falta pouco! Seu questionário da vaga {codigo_vaga} ficou pela metade.',
        'Você continua exatamente de onde parou: {link_prescreening}',
      ],
    },
    'es-AR': {
      lines: [
        '¡{nome}, falta poco! Tu cuestionario de la vacante {codigo_vaga} quedó por la mitad.',
        'Seguís exactamente desde donde lo dejaste: {link_prescreening}',
      ],
    },
  },
  {
    stepCode: 'P_L1', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Falta pouco! Seu questionário ficou pela metade',
      lines: [
        'Olá, {nome}!',
        'Seu questionário da vaga {codigo_vaga} ficou pela metade. Você continua exatamente de onde parou.',
        '[Botão: Continuar o questionário] → {link_prescreening}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: '¡Falta poco! Tu cuestionario quedó por la mitad',
      lines: [
        '¡Hola, {nome}!',
        'Tu cuestionario de la vacante {codigo_vaga} quedó por la mitad. Seguís exactamente desde donde lo dejaste.',
        '[Botón: Seguir con el cuestionario] → {link_prescreening}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'P_L1', medium: 'WHATSAPP', variant: 'MULTI',
    'pt-BR': {
      lines: [
        'Oi, {nome}, falta pouco! Seu questionário da vaga {codigo_vaga} ficou pela metade. É o primeiro de {n_vagas} pendentes.',
        'Você continua exatamente de onde parou: {link_prescreening}',
      ],
    },
    'es-AR': {
      lines: [
        '¡{nome}, falta poco! Tu cuestionario de la vacante {codigo_vaga} quedó por la mitad. Es el primero de {n_vagas} pendientes.',
        'Seguís exactamente desde donde lo dejaste: {link_prescreening}',
      ],
    },
  },
  {
    stepCode: 'P_L1', medium: 'EMAIL', variant: 'MULTI',
    'pt-BR': {
      subject: 'Falta pouco! Seu questionário ficou pela metade',
      lines: [
        'Olá, {nome}!',
        'Seu questionário da vaga {codigo_vaga} ficou pela metade. É o primeiro de {n_vagas} pendentes. Você continua exatamente de onde parou.',
        '[Botão: Continuar o questionário] → {link_prescreening}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: '¡Falta poco! Tu cuestionario quedó por la mitad',
      lines: [
        '¡Hola, {nome}!',
        'Tu cuestionario de la vacante {codigo_vaga} quedó por la mitad. Es el primero de {n_vagas} pendientes. Seguís exactamente desde donde lo dejaste.',
        '[Botón: Seguir con el cuestionario] → {link_prescreening}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'P_L2', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}! A vaga em *{localidade}* está recebendo candidaturas e só avaliamos quem conclui o questionário.',
        'Leva poucos minutos: {link_prescreening}',
        'Travou em alguma pergunta? Responda aqui que a gente ajuda.',
      ],
    },
    'es-AR': {
      lines: [
        '¡Hola, {nome}! La vacante en *{localidade}* está recibiendo postulaciones y solo evaluamos a quienes completan el cuestionario.',
        'Lleva pocos minutos: {link_prescreening}',
        '¿Te trabaste en alguna pregunta? Respondé acá y te ayudamos.',
      ],
    },
  },
  {
    stepCode: 'P_L2', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Só avaliamos quem conclui o questionário',
      lines: [
        'Olá, {nome}!',
        'A vaga em {localidade} está recebendo candidaturas e só avaliamos quem conclui o questionário. Leva poucos minutos.',
        '[Botão: Concluir meu questionário] → {link_prescreening}',
        'Travou em alguma pergunta? Responda este e-mail que a gente ajuda.',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Solo evaluamos a quienes completan el cuestionario',
      lines: [
        '¡Hola, {nome}!',
        'La vacante en {localidade} está recibiendo postulaciones y solo evaluamos a quienes completan el cuestionario. Lleva pocos minutos.',
        '[Botón: Completar mi cuestionario] → {link_prescreening}',
        '¿Te trabaste en alguna pregunta? Respondé este correo y te ayudamos.',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'P_L3', medium: 'WHATSAPP', variant: 'A',
    'pt-BR': {
      lines: [
        'Oi, {nome}, sua candidatura para *{localidade}* continua aberta, mas precisamos que você finalize o questionário para seguir.',
        '👉 {link_prescreening}',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, tu postulación para *{localidade}* sigue abierta, pero necesitamos que termines el cuestionario para avanzar.',
        '👉 {link_prescreening}',
      ],
    },
  },
  {
    stepCode: 'P_L3', medium: 'WHATSAPP', variant: 'B',
    'pt-BR': {
      lines: [
        'Oi, {nome}, para concluir sua candidatura falta enviar:',
        '👉 {item_pendente}',
        'Você poderia enviar em https://app.enlite.health?',
        'Se o documento demora para sair (como o certificado de antecedentes), responda com a data prevista que mantemos sua candidatura ativa.',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, para completar tu postulación falta subir:',
        '👉 {item_pendente}',
        '¿Podrías subirlo en https://app.enlite.health?',
        'Si el documento tarda en salir (como el certificado de antecedentes), respondé con la fecha prevista y mantenemos tu postulación activa.',
      ],
    },
  },
  {
    stepCode: 'P_L3', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Sua candidatura na EnLite está quase pronta',
      lines: [
        'Olá, {nome}!',
        'Você se candidatou à vaga {codigo_vaga} em {localidade}, mas ainda falta concluir o questionário de pré-seleção. Leva cerca de 10 minutos e você continua de onde parou.',
        '[Botão: Concluir meu questionário] → {link_prescreening}',
        'Se estiver faltando algum documento, você poderia enviar pelo portal https://app.enlite.health ou responder este e-mail com a data prevista?',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Tu postulación en EnLite está casi lista',
      lines: [
        '¡Hola, {nome}!',
        'Te postulaste a la vacante {codigo_vaga} en {localidade}, pero todavía falta completar el cuestionario de preselección. Lleva unos 10 minutos y seguís desde donde lo dejaste.',
        '[Botón: Completar mi cuestionario] → {link_prescreening}',
        'Si te falta algún documento, ¿podrías subirlo en el portal https://app.enlite.health o responder este correo con la fecha prevista?',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'P_L4', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Último aviso, {nome}: sua candidatura na vaga {codigo_vaga} será encerrada amanhã se o questionário não for concluído.',
        'Você poderia finalizar aqui? {link_prescreening}',
      ],
    },
    'es-AR': {
      lines: [
        'Último aviso, {nome}: tu postulación a la vacante {codigo_vaga} se cierra mañana si no completás el cuestionario.',
        '¿Podrías terminarlo acá? {link_prescreening}',
      ],
    },
  },
  {
    stepCode: 'P_L4', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Último aviso: sua candidatura na vaga {codigo_vaga}',
      lines: [
        'Olá, {nome}!',
        'Sua candidatura na vaga {codigo_vaga} será encerrada amanhã se o questionário não for concluído. Você poderia finalizar hoje?',
        '[Botão: Finalizar meu questionário] → {link_prescreening}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Último aviso: tu postulación a la vacante {codigo_vaga}',
      lines: [
        '¡Hola, {nome}!',
        'Tu postulación a la vacante {codigo_vaga} se cierra mañana si no completás el cuestionario. ¿Podrías terminarlo hoy?',
        '[Botón: Terminar mi cuestionario] → {link_prescreening}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'P_E', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, encerramos sua candidatura na vaga {codigo_vaga}. Seu cadastro segue ativo e você pode se candidatar a outras vagas quando quiser:',
        'https://jobs.enlite.health/',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, cerramos tu postulación a la vacante {codigo_vaga}. Tu registro sigue activo y podés postularte a otras vacantes cuando quieras:',
        'https://jobs.enlite.health/',
      ],
    },
  },
  {
    stepCode: 'P_E', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Encerramos sua candidatura na vaga {codigo_vaga}',
      lines: [
        'Olá, {nome}!',
        'Encerramos sua candidatura na vaga {codigo_vaga}. Seu cadastro segue ativo e você pode se candidatar a outras vagas quando quiser.',
        '[Botão: Ver vagas abertas] → https://jobs.enlite.health/',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Cerramos tu postulación a la vacante {codigo_vaga}',
      lines: [
        '¡Hola, {nome}!',
        'Cerramos tu postulación a la vacante {codigo_vaga}. Tu registro sigue activo y podés postularte a otras vacantes cuando quieras.',
        '[Botón: Ver vacantes abiertas] → https://jobs.enlite.health/',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'OK', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Pronto, {nome}! Recebemos seu questionário da vaga {codigo_vaga}. ✅',
        'Nossa equipe avalia hoje mesmo e te responde por aqui.',
      ],
    },
    'es-AR': {
      lines: [
        '¡Listo, {nome}! Recibimos tu cuestionario de la vacante {codigo_vaga}. ✅',
        'Nuestro equipo lo evalúa hoy mismo y te responde por acá.',
      ],
    },
  },
  {
    stepCode: 'OK', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Recebemos seu questionário ✅',
      lines: [
        'Olá, {nome}!',
        'Recebemos seu questionário da vaga {codigo_vaga}. Nossa equipe avalia hoje mesmo e te responde pelo WhatsApp e por e-mail.',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Recibimos tu cuestionario ✅',
      lines: [
        '¡Hola, {nome}!',
        'Recibimos tu cuestionario de la vacante {codigo_vaga}. Nuestro equipo lo evalúa hoy mismo y te responde por WhatsApp y por correo.',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
];
