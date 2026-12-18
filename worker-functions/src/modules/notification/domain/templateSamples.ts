/**
 * Valores de EXEMPLO das variáveis de template (spec 123, SUP-40).
 *
 * A Meta reprova na revisão um template cujo exemplo não parece o dado real; até aqui o exemplo era o NOME da variável
 * (`nome`, `hora_1`). Mapa único nome → amostra, sem PII (nomes e códigos inventados). `dia_n` varia por idioma.
 * Variável sem entrada → `undefined`: quem monta o Content (script da régua) reprova offline, nunca manda vazio.
 */
type Amostra = string | { pt: string; es: string };

const AMOSTRAS: Record<string, Amostra> = {
  nome: 'María',
  nome_recrutador: 'Lucía',
  codigo_vaga: '12-3',
  codigo_caso: 'A-204',
  localidade: 'Palermo',
  n_vagas: '2',
  minutos: '30',
  duracao: '30',
  data: '12/03', data_1: '12/03', data_2: '13/03', data_3: '14/03', data_inicio: '12/03',
  dia_1: { pt: 'terça', es: 'martes' },
  dia_2: { pt: 'quarta', es: 'miércoles' },
  dia_3: { pt: 'quinta', es: 'jueves' },
  hora: '14:00', hora_1: '14:00', hora_2: '15:00', hora_3: '16:00',
  turnos: { pt: 'seg a sex, 8h às 16h', es: 'lun a vie, 8 a 16 h' },
  tipo_servico: { pt: 'Acompanhamento terapêutico', es: 'Acompañamiento terapéutico' },
  item_pendente: { pt: 'certificado de antecedentes', es: 'certificado de antecedentes' },
  secao: { pt: 'Documentos', es: 'Documentos' },
  lista_vagas: 'Palermo (12-3), Belgrano (14-5)',
  link_vaga: 'https://enlite.health/vaga/12-3',
  link_agendamento: 'https://enlite.health/agendar/abc123',
  link_declinar: 'https://enlite.health/declinar/abc123',
  link_motivo: 'https://enlite.health/motivo/abc123',
  link_meet: 'https://enlite.health/meet/abc123',
  link_prescreening: 'https://enlite.health/prescreening/abc123',
};

/** `language` no formato da Twilio (`pt_BR`) ou do catálogo (`pt-BR`): só o prefixo importa. */
export function amostraDaVariavel(nome: string, language: string): string | undefined {
  const a = AMOSTRAS[nome];
  if (a === undefined || typeof a === 'string') return a;
  return language.toLowerCase().startsWith('es') ? a.es : a.pt;
}
