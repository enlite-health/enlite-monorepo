-- ROLLBACK_606_talentum_inbox_card_outcome.sql — par de rollback da migration 606. Só roda quando alguém aponta o caminho.
-- Apaga a coluna e o CHECK: os valores de `card_outcome` gravados até aqui se perdem (o código que os grava deve ser revertido antes).
BEGIN;
ALTER TABLE talentum_webhook_inbox DROP CONSTRAINT IF EXISTS talentum_webhook_inbox_card_outcome_check;
ALTER TABLE talentum_webhook_inbox DROP COLUMN IF EXISTS card_outcome;
COMMIT;
