-- ROLLBACK_602_daily_report_answer_picks.sql — par de rollback da migration 602 (change reporte-diario-pendente-om-cifra, F4B).
-- Mora em `migrations/pending/`; só roda quando alguém aponta o caminho. RECUSA se existir qualquer pick gravada
-- (perderia o histórico de sinais observados em informe recebido): aí o caminho é conserto para frente.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM daily_report_answer_picks) THEN
    RAISE EXCEPTION 'rollback_602_recusado: existe pick de informe gravada; reverter perderia o histórico (conserto para frente)';
  END IF;
END $$;
DROP TRIGGER IF EXISTS trg_602_lista_exige_pick ON daily_report_answers;
DROP FUNCTION IF EXISTS fn_602_lista_exige_pick();
DROP TABLE IF EXISTS daily_report_answer_picks;
DROP FUNCTION IF EXISTS fn_602_pick_coerente();
DROP FUNCTION IF EXISTS fn_602_pick_imutavel();
DROP INDEX IF EXISTS uq_daily_report_answers_answer_id;
ALTER TABLE daily_report_answers DROP COLUMN IF EXISTS answer_id;
COMMIT;
