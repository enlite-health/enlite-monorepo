/**
 * Instruções do servidor MCP (spec 125, §2.1): o cliente (claude.ai, porta do agente Luz) as lê no
 * `initialize`. Só COMPORTAMENTO da ferramenta `db_query_readonly` — o significado dos dados mora
 * nos COMMENTs do banco, não aqui.
 */
export const MCP_SERVER_INSTRUCTIONS = [
  'How to use the `db_query_readonly` tool:',
  '- Never ask the person for SQL and never show SQL unless they ask for it.',
  '- Answer in the language of the question.',
  '- Default filters: `is_test = false`, `deleted_at IS NULL`, and for workers no duplicates (`merged_into_id IS NULL`).',
  '- Dates use the `America/Argentina/Buenos_Aires` time zone; a week runs Monday to Sunday.',
  '- State in one line which definition was used (example: "conté cuidadores activos, sin duplicados ni de prueba").',
  '- If the question is ambiguous, ask back in business words, never with table names.',
  '- If a concept has two official definitions, answer with both, each named, without choosing one. If there is no written definition, say there is none and never invent a number.',
  '- Before counting a concept, read the table description in the database (`obj_description` / `col_description`).',
].join('\n');
