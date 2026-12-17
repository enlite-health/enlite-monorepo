/** Cores dos badges do card do Kanban (extraídas do KanbanCard — limite de 400 linhas). */

export const ACQUISITION_CHANNEL_STYLE: Record<string, { bg: string; text: string }> = {
  facebook: { bg: 'bg-blue-100', text: 'text-blue-700' },
  instagram: { bg: 'bg-pink-100', text: 'text-pink-700' },
  whatsapp: { bg: 'bg-green-100', text: 'text-green-700' },
  linkedin: { bg: 'bg-sky-100', text: 'text-sky-700' },
  site: { bg: 'bg-slate-200', text: 'text-slate-700' },
};

export const TALENTUM_STATUS_STYLE: Record<string, { bg: string; text: string }> = {
  INITIATED: { bg: 'bg-slate-100', text: 'text-slate-600' },
  PRE_SCREENING: { bg: 'bg-indigo-50', text: 'text-indigo-700' },
  IN_PROGRESS: { bg: 'bg-amber-50', text: 'text-amber-700' },
  COMPLETED: { bg: 'bg-blue-50', text: 'text-blue-700' },
  PENDING: { bg: 'bg-violet-50', text: 'text-violet-700' },
  QUALIFIED: { bg: 'bg-green-50', text: 'text-green-700' },
  IN_DOUBT: { bg: 'bg-orange-50', text: 'text-orange-700' },
  NOT_QUALIFIED: { bg: 'bg-red-50', text: 'text-red-600' },
};
