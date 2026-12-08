-- ROLLBACK_604_rate_limit_counters_hmac_e_comment.sql — par de rollback da migration 604.
-- Mora em `migrations/pending/`; só roda quando alguém aponta o caminho. Restaura só o COMMENT da 598; as linhas `otp-phone-*` apagadas não voltam (eram contadores de janela curta).
-- ATENÇÃO: o texto restaurado da 598 ("sem PII") é o que era FALSO para chaves sha256 de telefone; só faz sentido com o código antigo.
BEGIN;
COMMENT ON TABLE rate_limit_counters IS 'Contador de janela fixa dos limitadores por conta (express-rate-limit Store). Dono único do conceito "pedidos na janela". Chave com hash; sem PII.';
COMMENT ON COLUMN rate_limit_counters.key IS NULL;
COMMIT;
