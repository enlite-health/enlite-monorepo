/** Escapa texto para HTML (corpo e atributo entre aspas). Fonte única: e-mails, página de consentimento OAuth e relatórios. */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
