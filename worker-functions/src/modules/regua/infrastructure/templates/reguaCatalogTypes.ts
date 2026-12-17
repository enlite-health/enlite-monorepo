import type { Medium, StepCode, Variant } from '../../domain/types';

export type Language = 'pt-BR' | 'es-AR';

/** Botão quick-reply: `id` é o payload estático da DF-11 (REGUA_*), `title` o rótulo literal da fonte. */
export type ReguaButton = { id: string; title: string };

/** Texto de um idioma, da `fonte/`: 1 linha por linha da fonte, salvo SUP-39 (e-mail: `subject` à parte, sem a linha "Assunto:"). */
export type RawText = { subject?: string; lines: string[]; buttons?: ReguaButton[] };

/** Um bloco `###` da fonte, com os dois idiomas. */
export type RawBlock = { stepCode: StepCode; medium: Medium; variant: Variant; 'pt-BR': RawText; 'es-AR': RawText };

export type WhatsAppTemplate = {
  medium: 'WHATSAPP';
  stepCode: StepCode;
  variant: Variant;
  language: Language;
  slug: string;
  /** Variáveis `{nome}` do corpo, na ordem em que aparecem, sem repetir. */
  vars: string[];
  /** Linhas da fonte + rodapé de baixa (DF-20). */
  body: string;
  buttons: ReguaButton[];
};

export type EmailTemplate = {
  medium: 'EMAIL';
  stepCode: StepCode;
  variant: Variant;
  language: Language;
  subject: string;
  /** Linhas da fonte, literais (sem a de assunto e sem o link de baixa). */
  lines: string[];
  html: string;
  /** Destinos dos botões/links da fonte + `{link_baixa}` (DF-13). */
  links: string[];
};

export type ReguaTemplate = WhatsAppTemplate | EmailTemplate;
