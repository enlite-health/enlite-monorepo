-- ROLLBACK_621_regua_de_comunicacao.sql — par de rollback da migration 621 (spec 123, schema da régua).
--
-- QUANDO USAR: regressão detectada depois do deploy da 621 e decisão de reverter antes de um fix específico.
-- Mora em `migrations/pending/` (sem número) porque o runner lista `migrations/` sem recursão e aplicaria
-- um `621_rollback_*.sql` na próxima corrida; aqui só roda quando alguém aponta o caminho (ver pending/README.md).
--
-- Trava de dado: se já há instância da régua ou motivo de declínio gravado, o DROP perderia fato que não
-- existe em outro lugar — recusa (contagem no PR, OK do Gabriel antes). Idempotente: rodar 2x não erra.
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.regua_instances') IS NOT NULL AND EXISTS (SELECT 1 FROM regua_instances) THEN
    RAISE EXCEPTION 'ROLLBACK_621 recusado: regua_instances tem linhas';
  END IF;
  IF to_regclass('public.invite_decline_reasons') IS NOT NULL AND EXISTS (SELECT 1 FROM invite_decline_reasons) THEN
    RAISE EXCEPTION 'ROLLBACK_621 recusado: invite_decline_reasons tem linhas';
  END IF;
END $$;

-- Os GRANTs da 621 (SUP-19) somem junto com o DROP das tabelas: nada a revogar à parte.
DROP TABLE IF EXISTS invite_decline_reasons;
DROP TABLE IF EXISTS regua_recruiter_signals;
DROP TABLE IF EXISTS regua_steps;
DROP TABLE IF EXISTS regua_instances;
DROP FUNCTION IF EXISTS fn_purge_regua_retention();
DELETE FROM iam.mcp_ro_column_review
 WHERE schema_name = 'public'
   AND table_name IN ('regua_instances','regua_steps','regua_recruiter_signals','invite_decline_reasons');
