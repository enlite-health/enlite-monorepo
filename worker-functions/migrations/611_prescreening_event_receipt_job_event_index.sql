-- 611 — spec 116 (D-23): índice do recibo por (vaga, tipo de evento). A rota "Notas por pergunta" e a leitura de
-- inversões buscam os recibos ANALYZED de uma vaga; hoje o recibo só tem índice por sessão (608), então cada clique
-- varreria a tabela inteira. Aditiva e idempotente. Sem RLS nem GRANT novo (índice).
-- ROLLBACK: migrations/pending/ROLLBACK_611_prescreening_event_receipt_job_event_index.sql
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS idx_prescreening_event_receipt_job_event
  ON prescreening_event_receipt (job_posting_id, event_type);
