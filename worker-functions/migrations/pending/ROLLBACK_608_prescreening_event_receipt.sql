-- ROLLBACK_608_prescreening_event_receipt.sql — par de rollback da migration 608 (spec 114, T021). Só roda quando alguém aponta o caminho.
-- Descarta o recibo dos eventos de pré-screening: desligar a rota de eventos antes.
BEGIN;
DROP TABLE IF EXISTS prescreening_event_receipt;
COMMIT;
