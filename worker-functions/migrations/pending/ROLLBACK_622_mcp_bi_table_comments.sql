-- ROLLBACK_622_mcp_bi_table_comments.sql — par de rollback da migration 622.
-- Mora em `migrations/pending/`; só roda quando alguém aponta o caminho. Os 5 alvos não tinham comentário antes da 622.
BEGIN;
COMMENT ON TABLE encuadres IS NULL;
COMMENT ON TABLE patients IS NULL;
COMMENT ON TABLE enquadre_event_participants IS NULL;
COMMENT ON TABLE encuadres_backup_pre_f5 IS NULL;
COMMENT ON TABLE encuadres_consolidation_audit IS NULL;
COMMIT;
