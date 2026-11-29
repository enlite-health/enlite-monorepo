-- ROLLBACK_601_daily_report_om_opcoes.sql — par de rollback da migration 601 (change reporte-diario-pendente-om-cifra, F4A).
-- Mora em `migrations/pending/`; só roda quando alguém aponta o caminho. RECUSA se existir qualquer sinal gravado ou resposta OM
-- (perderia texto clínico cifrado / histórico de informe): aí o caminho é conserto para frente.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM therapeutic_project_om_options) THEN
    RAISE EXCEPTION 'rollback_601_recusado: existe sinal de OM gravado; reverter perderia o texto (conserto para frente)';
  END IF;
  IF EXISTS (SELECT 1 FROM daily_report_answers WHERE scale_code = 'OM') THEN
    RAISE EXCEPTION 'rollback_601_recusado: existe resposta OM em informe recebido';
  END IF;
END $$;
DROP TRIGGER IF EXISTS trg_601_tp_om_option_imutavel ON therapeutic_project_om_options;
DROP FUNCTION IF EXISTS fn_601_tp_om_option_imutavel();
DROP TABLE IF EXISTS therapeutic_project_om_options;
DELETE FROM daily_report_scale_options WHERE scale_code = 'OM' AND option_code IN ('NINGUNA', 'LISTA');
COMMIT;
