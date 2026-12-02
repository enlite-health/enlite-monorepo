-- Migration 604: rate_limit_counters — chaves de telefone passam a HMAC(pepper); apaga as antigas (sha256 puro); corrige o COMMENT.
-- (change app-prestador-entrada-e-celular-internacional, achados 23/41; decisão do Gabriel: expurgo + HMAC com pepper)
--
-- PROBLEMA: as chaves `otp-phone-win:*` e `otp-phone-day:*` eram `prefix:sha256(telefone E.164)`. Telefone tem espaço de busca pequeno:
-- sha256 sem sal se inverte por força bruta, e a linha nunca era apagada. Então o COMMENT da 598 ("sem PII") era falso: hash de
-- telefone sem sal é dado pessoal (pseudônimo reversível). O código novo (PgRateLimitStore + OTP_PHONE_PEPPER) grava HMAC-SHA256(pepper, telefone).
--
-- POR QUE APAGAR É SEGURO: (1) após o deploy o código não calcula mais a chave antiga — as linhas sha256 ficam ÓRFÃS (ninguém as lê
-- nem as atualiza); (2) são contadores de janela de 15 min e 24 h: o pior efeito de apagar é um telefone ganhar uma janela nova
-- (≤ 3 envios/15 min e ≤ 10/dia) — o mesmo que já acontece sozinho quando a janela vence. O teto GLOBAL e o por país não estão aqui
-- (prefixos `otp-ddi`/`otp-foreign`/ledger) e não mudam. Chaves de outros limitadores (uid/IP em sha256) NÃO são tocadas: fora do escopo.
--
-- Expurgo contínuo das linhas vencidas: MessagingRetentionService (job semanal existente), não esta migration.
-- Roda como `enlite_app` (dono da tabela). Idempotente (2x). Sem BEGIN/COMMIT (o runner envolve). SEM GRANT/REVOKE.
-- Rollback: `migrations/pending/ROLLBACK_604_rate_limit_counters_hmac_e_comment.sql` (só o COMMENT; as linhas apagadas não voltam e não precisam).

DELETE FROM rate_limit_counters WHERE key LIKE 'otp-phone-win:%' OR key LIKE 'otp-phone-day:%';

COMMENT ON TABLE rate_limit_counters IS 'Contador de janela fixa dos limitadores por conta (express-rate-limit Store). Dono único do conceito "pedidos na janela". A chave é prefix:hash da chave do limitador (uid/IP em sha256; telefone do OTP em HMAC-SHA256 com pepper OTP_PHONE_PEPPER, fora do banco). É pseudônimo, não anônimo: linhas vencidas são apagadas pelo MessagingRetentionService (semanal).';
COMMENT ON COLUMN rate_limit_counters.key IS 'prefix:hex(64). sha256 (limitadores por uid/IP) ou HMAC-SHA256 com pepper (otp-phone-*). Nunca o valor cru.';
