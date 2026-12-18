// Régua 01 · Convite. Texto COPIADO de specs/123-regua-de-comunicacao/fonte/regua-de-comunicacao.md — não reescrever.
// O teste reguaTemplateCatalog.r01r02.test.ts compara cada bloco com tests/fixtures/regua-fonte.md.
import type { RawBlock, ReguaButton } from './reguaCatalogTypes';

const apply = (title: string): ReguaButton => ({ id: 'REGUA_APPLY', title });
const yes = (title: string): ReguaButton => ({ id: 'REGUA_YES', title });
const decline: ReguaButton = { id: 'REGUA_DECLINE', title: 'Declinar' };

export const R01_BLOCKS: RawBlock[] = [
  {
    stepCode: 'C0', medium: 'WHATSAPP', variant: 'A',
    'pt-BR': {
      lines: [
        'Olá, {nome}! Aqui é a Luz, da EnLite Health.',
        'Temos uma vaga no seu perfil pertinho de você, em *{localidade}*.',
        '👉 Serviço: {tipo_servico}',
        '⏰ Turnos: {turnos}',
        '📅 Início previsto: {data_inicio}',
        'Veja os detalhes e se inscreva em um clique: {link_vaga}',
      ],
      buttons: [apply('Quero me candidatar'), decline],
    },
    'es-AR': {
      lines: [
        '¡Hola, {nome}! Soy Luz, de EnLite Health.',
        'Tenemos una vacante para tu perfil muy cerca tuyo, en *{localidade}*.',
        '👉 Servicio: {tipo_servico}',
        '⏰ Turnos: {turnos}',
        '📅 Inicio previsto: {data_inicio}',
        'Mirá los detalles y postulate en un clic: {link_vaga}',
      ],
      buttons: [apply('Quiero postularme'), decline],
    },
  },
  {
    stepCode: 'C0', medium: 'WHATSAPP', variant: 'B',
    'pt-BR': {
      lines: [
        'Oi, {nome}, chegou um novo paciente perto de você, em *{localidade}* (caso {codigo_caso}).',
        '⏰ {turnos} · 📅 início {data_inicio}',
      ],
      buttons: [apply('Ver a vaga'), decline],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, llegó un nuevo paciente cerca tuyo, en *{localidade}* (caso {codigo_caso}).',
        '⏰ {turnos} · 📅 inicio {data_inicio}',
      ],
      buttons: [apply('Ver la vacante'), decline],
    },
  },
  {
    stepCode: 'C0', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Nova vaga perto de você em {localidade}',
      lines: [
        'Olá, {nome}!',
        'Temos uma vaga no seu perfil pertinho de você, em {localidade}.',
        'Serviço: {tipo_servico} · Turnos: {turnos} · Início previsto: {data_inicio}',
        'As inscrições ficam abertas por poucas horas e os horários de encuadre são preenchidos por ordem de inscrição.',
        '[Botão: Quero me candidatar] → {link_vaga}',
        'Não tem interesse? [Link: Declinar] → {link_declinar}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Nueva vacante cerca tuyo en {localidade}',
      lines: [
        '¡Hola, {nome}!',
        'Tenemos una vacante para tu perfil muy cerca tuyo, en {localidade}.',
        'Servicio: {tipo_servico} · Turnos: {turnos} · Inicio previsto: {data_inicio}',
        'Las inscripciones quedan abiertas por pocas horas y los horarios de encuadre se completan por orden de inscripción.',
        '[Botón: Quiero postularme] → {link_vaga}',
        '¿No te interesa? [Link: Declinar] → {link_declinar}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'C0', medium: 'WHATSAPP', variant: 'URGENT',
    'pt-BR': {
      lines: [
        '🔴 Vaga urgente em *{localidade}*, {nome}!',
        '⏰ {turnos} · 📅 início {data_inicio}',
        'Os horários de encuadre são preenchidos por ordem de inscrição: {link_vaga}',
      ],
      buttons: [apply('Quero me candidatar'), decline],
    },
    'es-AR': {
      lines: [
        '🔴 ¡Vacante urgente en *{localidade}*, {nome}!',
        '⏰ {turnos} · 📅 inicio {data_inicio}',
        'Los horarios de encuadre se completan por orden de inscripción: {link_vaga}',
      ],
      buttons: [apply('Quiero postularme'), decline],
    },
  },
  {
    stepCode: 'C0', medium: 'EMAIL', variant: 'URGENT',
    'pt-BR': {
      subject: '🔴 Vaga urgente em {localidade}',
      lines: [
        'Olá, {nome}!',
        'Temos uma vaga urgente no seu perfil em {localidade}.',
        'Turnos: {turnos} · Início previsto: {data_inicio}',
        'Os horários de encuadre são preenchidos por ordem de inscrição.',
        '[Botão: Quero me candidatar] → {link_vaga}',
        'Não tem interesse? [Link: Declinar] → {link_declinar}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: '🔴 Vacante urgente en {localidade}',
      lines: [
        '¡Hola, {nome}!',
        'Tenemos una vacante urgente para tu perfil en {localidade}.',
        'Turnos: {turnos} · Inicio previsto: {data_inicio}',
        'Los horarios de encuadre se completan por orden de inscripción.',
        '[Botón: Quiero postularme] → {link_vaga}',
        '¿No te interesa? [Link: Declinar] → {link_declinar}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'C_L1', medium: 'WHATSAPP', variant: 'A',
    'pt-BR': {
      lines: [
        '⏰ {nome}, a vaga em *{localidade}* está recebendo inscrições agora.',
        'Os horários de encuadre são preenchidos por ordem de inscrição. Que tal se inscrever agora para garantir o seu?',
        '{link_vaga}',
      ],
      buttons: [apply('Quero me candidatar'), decline],
    },
    'es-AR': {
      lines: [
        '⏰ {nome}, la vacante en *{localidade}* está recibiendo inscripciones ahora.',
        'Los horarios de encuadre se completan por orden de inscripción. ¿Te inscribís ahora para asegurar tu lugar?',
        '{link_vaga}',
      ],
      buttons: [apply('Quiero postularme'), decline],
    },
  },
  {
    stepCode: 'C_L1', medium: 'WHATSAPP', variant: 'B',
    'pt-BR': {
      lines: [
        'Oi, {nome}, ainda dá tempo! 👉 *{localidade}* · ⏰ {turnos}',
        'Quem se inscreve primeiro escolhe primeiro o horário de encuadre: {link_vaga}',
      ],
      buttons: [apply('Quero me candidatar'), decline],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, ¡todavía estás a tiempo! 👉 *{localidade}* · ⏰ {turnos}',
        'Quien se inscribe primero elige primero su horario de encuadre: {link_vaga}',
      ],
      buttons: [apply('Quiero postularme'), decline],
    },
  },
  {
    stepCode: 'C_L1', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'A vaga em {localidade} está recebendo inscrições agora',
      lines: [
        'Olá, {nome}!',
        'A vaga em {localidade} ({turnos}) está recebendo inscrições agora. Quem se inscreve primeiro escolhe primeiro o horário de encuadre.',
        '[Botão: Quero me candidatar] → {link_vaga}',
        'Não tem interesse? [Link: Declinar] → {link_declinar}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'La vacante en {localidade} está recibiendo inscripciones ahora',
      lines: [
        '¡Hola, {nome}!',
        'La vacante en {localidade} ({turnos}) está recibiendo inscripciones ahora. Quien se inscribe primero elige primero su horario de encuadre.',
        '[Botón: Quiero postularme] → {link_vaga}',
        '¿No te interesa? [Link: Declinar] → {link_declinar}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'C_L2', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, a vaga em *{localidade}* ainda está aberta.',
        'Você ainda tem interesse? Se sim, você poderia se inscrever para escolher seu horário de encuadre? {link_vaga}',
      ],
      buttons: [yes('Sim, quero a vaga'), decline],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, la vacante en *{localidade}* sigue abierta.',
        '¿Todavía te interesa? Si es así, ¿podrías inscribirte para elegir tu horario de encuadre? {link_vaga}',
      ],
      buttons: [yes('Quiero la vacante'), decline],
    },
  },
  {
    // SUP-27: o passo não tem bloco na fonte; reaproveita LITERAL a linha do link do C0 variante A. Sem botões.
    stepCode: 'C_L2_YES', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': { lines: ['Veja os detalhes e se inscreva em um clique: {link_vaga}'] },
    'es-AR': { lines: ['Mirá los detalles y postulate en un clic: {link_vaga}'] },
  },
  {
    stepCode: 'C_L2', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Você ainda tem interesse na vaga em {localidade}?',
      lines: [
        'Olá, {nome}!',
        'A vaga em {localidade} ainda está aberta. Se você ainda tem interesse, você poderia se inscrever para escolher seu horário de encuadre?',
        '[Botão: Sim, quero a vaga] → {link_vaga}',
        'Não tem interesse? [Link: Declinar] → {link_declinar}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: '¿Todavía te interesa la vacante en {localidade}?',
      lines: [
        '¡Hola, {nome}!',
        'La vacante en {localidade} sigue abierta. Si todavía te interesa, ¿podrías inscribirte para elegir tu horario de encuadre?',
        '[Botón: Sí, quiero la vacante] → {link_vaga}',
        '¿No te interesa? [Link: Declinar] → {link_declinar}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    stepCode: 'C_E', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Oi, {nome}, encerramos as inscrições da vaga {codigo_vaga}. Seu cadastro continua ativo e você vai receber as próximas vagas da sua região.',
        'Todas as vagas do dia: https://jobs.enlite.health/',
      ],
    },
    'es-AR': {
      lines: [
        'Hola, {nome}, cerramos las inscripciones de la vacante {codigo_vaga}. Tu registro sigue activo y vas a recibir las próximas vacantes de tu zona.',
        'Todas las vacantes del día: https://jobs.enlite.health/',
      ],
    },
  },
  {
    stepCode: 'C_E', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Inscrições encerradas: vaga {codigo_vaga}',
      lines: [
        'Olá, {nome}!',
        'Encerramos as inscrições da vaga {codigo_vaga}. Seu cadastro continua ativo e você vai receber as próximas vagas da sua região.',
        '[Botão: Ver todas as vagas do dia] → https://jobs.enlite.health/',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Inscripciones cerradas: vacante {codigo_vaga}',
      lines: [
        '¡Hola, {nome}!',
        'Cerramos las inscripciones de la vacante {codigo_vaga}. Tu registro sigue activo y vas a recibir las próximas vacantes de tu zona.',
        '[Botón: Ver todas las vacantes del día] → https://jobs.enlite.health/',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
  {
    // Os motivos vão como lista numerada no texto (a fonte não os põe como botão no WhatsApp).
    stepCode: 'R', medium: 'WHATSAPP', variant: 'NONE',
    'pt-BR': {
      lines: [
        'Obrigada por avisar, {nome}! Pode nos contar o motivo? Assim enviamos vagas mais certeiras.',
        '1 - Horário',
        '2 - Distância',
        '3 - Perfil do paciente',
        '4 - Outro',
      ],
    },
    'es-AR': {
      lines: [
        '¡Gracias por avisarnos, {nome}! ¿Nos contás el motivo? Así te enviamos vacantes más acertadas.',
        '1 - Horario',
        '2 - Distancia',
        '3 - Perfil del paciente',
        '4 - Otro',
      ],
    },
  },
  {
    stepCode: 'R', medium: 'EMAIL', variant: 'NONE',
    'pt-BR': {
      subject: 'Obrigada por avisar, {nome}',
      lines: [
        'Olá, {nome}!',
        'Obrigada por avisar que não vai seguir com a vaga {codigo_vaga}. Pode nos contar o motivo? Assim enviamos vagas mais certeiras.',
        '[Botão: Horário] [Botão: Distância] [Botão: Perfil do paciente] [Botão: Outro] → {link_motivo}',
        'Um abraço,',
        'Luz — EnLite Health',
      ],
    },
    'es-AR': {
      subject: 'Gracias por avisarnos, {nome}',
      lines: [
        '¡Hola, {nome}!',
        'Gracias por avisarnos que no vas a seguir con la vacante {codigo_vaga}. ¿Nos contás el motivo? Así te enviamos vacantes más acertadas.',
        '[Botón: Horario] [Botón: Distancia] [Botón: Perfil del paciente] [Botón: Otro] → {link_motivo}',
        'Un abrazo,',
        'Luz — EnLite Health',
      ],
    },
  },
];
