-- ROLLBACK_599_daily_report_relato_cifrado.sql — par de rollback da migration 599 (change reporte-diario-pendente-om-cifra).
-- Mora em `migrations/pending/`; só roda quando alguém aponta o caminho. PERDE o relato de todo informe cifrado: por isso RECUSA se existir algum
-- (aí o caminho é conserto para frente, nunca apagar relato). Só serve antes de o 1º informe cifrado entrar.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM daily_reports WHERE narrative_encrypted IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback_599_recusado: existe informe com relato cifrado; reverter perderia o texto (conserto para frente)';
  END IF;
END $$;
DROP TRIGGER IF EXISTS trg_599_narrative_so_cifrada ON daily_reports;
DROP FUNCTION IF EXISTS fn_599_narrative_so_cifrada();
ALTER TABLE daily_reports DROP CONSTRAINT IF EXISTS daily_reports_narrative_um;
ALTER TABLE daily_reports DROP CONSTRAINT IF EXISTS daily_reports_narrative_len;
ALTER TABLE daily_reports DROP COLUMN IF EXISTS narrative_encrypted;
ALTER TABLE daily_reports ALTER COLUMN narrative SET NOT NULL;
ALTER TABLE daily_reports ADD CONSTRAINT daily_reports_narrative_len CHECK (char_length(btrim(narrative)) BETWEEN 1 AND 8000);
COMMENT ON COLUMN daily_reports.narrative IS 'Relatório descritivo (texto clínico livre, 1..8000 após trim). NUNCA em log/erro. Sai só com daily_report_narrative:read.';
COMMIT;
