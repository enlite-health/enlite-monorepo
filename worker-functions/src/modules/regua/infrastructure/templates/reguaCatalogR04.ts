// Régua 04 · Encuadre. Texto COPIADO de specs/123-regua-de-comunicacao/fonte/regua-de-comunicacao.md — não reescrever.
// O teste reguaTemplateCatalog.r03r04.test.ts compara cada bloco com tests/fixtures/regua-fonte.md.
// Nenhum bloco WhatsApp desta régua tem botão na fonte (link no texto; escolha de horário por número): buttons fica vazio.
import type { RawBlock } from './reguaCatalogTypes';

export const R04_BLOCKS: RawBlock[] = [
  {
    stepCode: 'S0', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, sua candidatura da vaga {codigo_vaga} está completa! ✅',
        'Hoje mesmo nossa equipe avalia seu perfil e sua disponibilidade, e te responde por aqui.',
      ],
    },
    'es-AR': {
      lines: [
        '¡{nome}, tu postulación a la vacante {codigo_vaga} está completa! ✅',
        'Hoy mismo nuestro equipo evalúa tu perfil y tu disponibilidad, y te responde por acá.',
      ],
    },
  },
  {
    stepCode: 'S0', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Sua candidatura está completa ✅',
      lines: [
        'Olá, {nome}!',
        'Sua candidatura da vaga {codigo_vaga} está completa. Hoje mesmo nossa equipe avalia seu perfil e sua disponibilidade, e te responde pelo WhatsApp e por e-mail.',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Tu postulación está completa ✅',
      lines: [
        '¡Hola, {nome}!',
        'Tu postulación a la vacante {codigo_vaga} está completa. Hoy mismo nuestro equipo evalúa tu perfil y tu disponibilidad, y te responde por WhatsApp y por correo.',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'S2', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, aqui é a Luz, com uma boa notícia',
        'Parabéns, {nome}! Seu perfil foi pré-selecionado para o caso {codigo_caso}',
        'Vamos agendar a entrevista de encuadre terapêutico? Ela é online, pelo Google Meet, e dura cerca de {duracao} minutos.',
        'Qual destes horários fica melhor para você?',
        '1 - {data_1}, {dia_1}, {hora_1}',
        '2 - {data_2}, {dia_2}, {hora_2}',
        '3 - {data_3}, {dia_3}, {hora_3}',
        'É só responder com o número da opção. Aguardamos sua escolha',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, soy Luz y te traigo una buena noticia',
        '¡Felicitaciones, {nome}! Tu perfil quedó preseleccionado para el caso {codigo_caso}',
        '¿Agendamos la entrevista de encuadre terapéutico? Es online, por Google Meet, y dura unos {duracao} minutos.',
        '¿Cuál de estos horarios te queda mejor?',
        '1 - {data_1}, {dia_1}, {hora_1}',
        '2 - {data_2}, {dia_2}, {hora_2}',
        '3 - {data_3}, {dia_3}, {hora_3}',
        'Solo tenés que responder con el número de la opción. Esperamos tu elección',
      ],
    },
  },
  {
    stepCode: 'S2', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Parabéns! Vamos agendar seu encuadre terapêutico – caso {codigo_caso}',
      lines: [
        'Olá, {nome}!',
        'Seu perfil foi pré-selecionado para o caso {codigo_caso}, em {localidade}. O próximo passo é a entrevista de encuadre terapêutico, online pelo Google Meet. Nela você conhece o caso e a equipe clínica.',
        'Qual horário fica melhor para você? {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}',
        '[Botão: Escolher meu horário] → {link_agendamento}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: '¡Felicitaciones! Agendemos tu encuadre terapéutico – caso {codigo_caso}',
      lines: [
        '¡Hola, {nome}!',
        'Tu perfil quedó preseleccionado para el caso {codigo_caso}, en {localidade}. El próximo paso es la entrevista de encuadre terapéutico, online por Google Meet. Ahí conocés el caso y al equipo clínico.',
        '¿Qué horario te queda mejor? {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}',
        '[Botón: Elegir mi horario] → {link_agendamento}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'S2R', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, ainda não recebemos sua escolha de horário para o encuadre do caso {codigo_caso}.',
        'Você poderia responder 1, 2 ou 3? Se nenhum horário servir, me conte quando você pode',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, todavía no recibimos tu elección de horario para el encuadre del caso {codigo_caso}.',
        '¿Podrías responder 1, 2 o 3? Si ningún horario te sirve, contame cuándo podés',
      ],
    },
  },
  {
    stepCode: 'S2R', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Falta escolher seu horário de encuadre — caso {codigo_caso}',
      lines: [
        'Olá, {nome}!',
        'Ainda não recebemos sua escolha de horário para o encuadre do caso {codigo_caso}.',
        'Opções: {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}',
        '[Botão: Escolher meu horário] → {link_agendamento}',
        'Se nenhum horário servir, responda este e-mail contando quando você pode.',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Falta elegir tu horario de encuadre — caso {codigo_caso}',
      lines: [
        '¡Hola, {nome}!',
        'Todavía no recibimos tu elección de horario para el encuadre del caso {codigo_caso}.',
        'Opciones: {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}',
        '[Botón: Elegir mi horario] → {link_agendamento}',
        'Si ningún horario te sirve, respondé este correo contándonos cuándo podés.',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'S3', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Confirmado, {nome}! ✅',
        'Encuadre do caso {codigo_caso}: ⏰ {data}, {hora}',
        'Link: {link_meet}',
        'Você poderia entrar 5 minutos antes, com câmera e em um lugar tranquilo?',
      ],
    },
    'es-AR': {
      lines: [
        '¡Confirmado, {nome}! ✅',
        'Encuadre del caso {codigo_caso}: ⏰ {data}, {hora}',
        'Link: {link_meet}',
        '¿Podrías entrar 5 minutos antes, con cámara y en un lugar tranquilo?',
      ],
    },
  },
  {
    stepCode: 'S3', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Encuadre confirmado ✅ {data}, {hora} — caso {codigo_caso}',
      lines: [
        'Olá, {nome}!',
        'Seu encuadre do caso {codigo_caso} está confirmado para {data}, às {hora}, pelo Google Meet.',
        '[Botão: Entrar no encuadre] → {link_meet}',
        'Você poderia entrar 5 minutos antes, com câmera e em um lugar tranquilo?',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Encuadre confirmado ✅ {data}, {hora} — caso {codigo_caso}',
      lines: [
        '¡Hola, {nome}!',
        'Tu encuadre del caso {codigo_caso} está confirmado para el {data}, a las {hora}, por Google Meet.',
        '[Botón: Entrar al encuadre] → {link_meet}',
        '¿Podrías entrar 5 minutos antes, con cámara y en un lugar tranquilo?',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'S4_24H', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, amanhã às {hora} é o seu encuadre do caso {codigo_caso}.',
        'Link: {link_meet}',
        'Algum imprevisto? Responda aqui que reagendamos.',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, mañana a las {hora} es tu encuadre del caso {codigo_caso}.',
        'Link: {link_meet}',
        '¿Tuviste algún imprevisto? Respondé acá y lo reprogramamos.',
      ],
    },
  },
  {
    stepCode: 'S4_24H', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Amanhã às {hora}: seu encuadre do caso {codigo_caso}',
      lines: [
        'Olá, {nome}!',
        'Amanhã às {hora} é o seu encuadre do caso {codigo_caso}.',
        '[Botão: Entrar no encuadre] → {link_meet}',
        'Algum imprevisto? Responda este e-mail que reagendamos.',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Mañana a las {hora}: tu encuadre del caso {codigo_caso}',
      lines: [
        '¡Hola, {nome}!',
        'Mañana a las {hora} es tu encuadre del caso {codigo_caso}.',
        '[Botón: Entrar al encuadre] → {link_meet}',
        '¿Tuviste algún imprevisto? Respondé este correo y lo reprogramamos.',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'S4_15M', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        '⏰ {nome}, seu encuadre começa em 15 minutos, às {hora}: {link_meet}',
        'Você poderia entrar com câmera e em um lugar tranquilo?',
      ],
    },
    'es-AR': {
      lines: [
        '⏰ {nome}, tu encuadre empieza en 15 minutos, a las {hora}: {link_meet}',
        '¿Podrías entrar con cámara y en un lugar tranquilo?',
      ],
    },
  },
  {
    stepCode: 'S4_15M', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: '⏰ Seu encuadre começa em 15 minutos',
      lines: [
        'Olá, {nome}!',
        'Seu encuadre do caso {codigo_caso} começa em 15 minutos, às {hora}. Você poderia entrar com câmera e em um lugar tranquilo?',
        '[Botão: Entrar no encuadre] → {link_meet}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: '⏰ Tu encuadre empieza en 15 minutos',
      lines: [
        '¡Hola, {nome}!',
        'Tu encuadre del caso {codigo_caso} empieza en 15 minutos, a las {hora}. ¿Podrías entrar con cámara y en un lugar tranquilo?',
        '[Botón: Entrar al encuadre] → {link_meet}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'S4B', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, vimos que você não conseguiu entrar no encuadre de hoje. Imprevistos acontecem',
        'Vamos marcar um novo horário? Qual destas opções fica melhor para você?',
        '1 - {data_1}, {dia_1}, {hora_1}',
        '2 - {data_2}, {dia_2}, {hora_2}',
        '3 - {data_3}, {dia_3}, {hora_3}',
        'Responda com o número da opção ou [Não tenho mais interesse].',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, vimos que no pudiste entrar al encuadre de hoy. Los imprevistos pasan',
        '¿Agendamos un nuevo horario? ¿Cuál de estas opciones te queda mejor?',
        '1 - {data_1}, {dia_1}, {hora_1}',
        '2 - {data_2}, {dia_2}, {hora_2}',
        '3 - {data_3}, {dia_3}, {hora_3}',
        'Respondé con el número de la opción o [Ya no me interesa].',
      ],
    },
  },
  {
    stepCode: 'S4B', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Vamos marcar um novo horário para o seu encuadre?',
      lines: [
        'Olá, {nome}!',
        'Vimos que você não conseguiu entrar no encuadre de hoje. Imprevistos acontecem. Vamos marcar um novo horário?',
        'Opções: {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}',
        '[Botão: Escolher novo horário] → {link_agendamento}',
        'Não tem mais interesse? [Link: Não tenho mais interesse] → {link_declinar}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: '¿Agendamos un nuevo horario para tu encuadre?',
      lines: [
        '¡Hola, {nome}!',
        'Vimos que no pudiste entrar al encuadre de hoy. Los imprevistos pasan. ¿Agendamos un nuevo horario?',
        'Opciones: {data_1}, {hora_1} · {data_2}, {hora_2} · {data_3}, {hora_3}',
        '[Botón: Elegir nuevo horario] → {link_agendamento}',
        '¿Ya no te interesa? [Link: Ya no me interesa] → {link_declinar}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
];
