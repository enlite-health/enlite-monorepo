-- Migration 622 (spec 125, §2.2): descricao de negocio nas tabelas que o conector claude.ai (enlite_mcp_ro) le.
--
-- So comentarios de catalogo (sem DDL/DML). Cada texto sai de fonte escrita, citada na linha acima do COMMENT; alvo
-- cuja fonte nao diz o que a tabela/coluna significa NAO e comentado aqui (fica na lista de achados da spec).
-- Nao sobrescreve comentario existente: os 5 alvos estavam sem comentario (medido apos aplicar 001-620).
-- ROLLBACK: migrations/pending/ROLLBACK_622_mcp_bi_table_comments.sql (COMMENT ... IS NULL).

SET LOCAL lock_timeout = '5s';

-- fonte: docs/referencia/glossario.md:39 · memory/gestao-a-vista-metricas.md:29 · .claude/skills/relatorio-enquadres/SKILL.md:25
COMMENT ON TABLE encuadres IS
  'Registro de entrevista/matching AT↔caso (um encuadre). O relatório semanal de enquadres conta enquadre_events + enquadre_event_participants, não esta tabela. interview_date parou de ser gravado em 24/03/2026 (auditoria de 30/07/2026).';

-- fonte: memory/fluxo-canonico-paciente-vacante-itinerario.md:13 (quadro A) · :17 (saida de Admissao) · :27-28 (numero do caso)
COMMENT ON TABLE patients IS
  'Uma linha = um paciente; o número do caso é o número do paciente, e a vaga é <paciente>#<ordinal> (nunca o número do paciente). status é o quadro A (paciente/admissão); o paciente sai de Admissão no lançamento da vaga, não no rascunho.';

-- fonte: .claude/skills/relatorio-enquadres/SKILL.md:25 · :28 · :29
COMMENT ON TABLE enquadre_event_participants IS
  'Uma linha = um prestador na lista de um enquadre (enquadre_events). created_at = hora em que a pessoa entrou na lista (reconvocação conta de novo); added_by_uid = quem do time a adicionou. Para contar colocados: só participantes não removidos.';

-- fonte: specs/125-mcp-bi-guia-de-negocio/spec.md §2.2 (linha 39) — sem nomear tabela viva: nenhuma fonte a nomeia.
COMMENT ON TABLE encuadres_backup_pre_f5 IS 'NÃO usar para contagem.';
COMMENT ON TABLE encuadres_consolidation_audit IS 'NÃO usar para contagem.';
