-- Medição da migration 605 (normalize_phone_ar: brancos do .trim() do JS). SOMENTE LEITURA, SOMENTE CONTAGEM, sem PII.
-- Rodar ANTES do merge, contra prd, pelo Gabriel:  psql "$URL" -X -f worker-functions/scripts/medicao-605-phone-brancos.sql
-- (VERBOSITY terse: o DETAIL de um erro ecoaria a linha do banco.) Zero em toda contagem = "nenhuma ficha afetada"; só vale se `total_workers` > 0.
\set VERBOSITY terse
BEGIN READ ONLY;

SELECT 'usuario' AS k, current_user::text AS v;
SELECT 'total_workers' AS k, count(*)::bigint AS n FROM workers;

-- Brancos do JS (.trim): TAB LF VT FF CR SP NBSP U+1680 U+2000-200A U+2028 U+2029 U+202F U+205F U+3000 U+FEFF
-- (1) quantas fichas têm esses brancos no phone (qualquer posição)
SELECT 'phone_com_branco_js' AS k, count(*)::bigint AS n FROM workers
 WHERE phone ~ '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]';
-- (2) quantas têm branco ≠ espaço comum (U+0020) — as únicas que a 603 trata diferente do TS
SELECT 'phone_com_branco_alem_do_espaco' AS k, count(*)::bigint AS n FROM workers
 WHERE phone ~ '[\t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]';
-- (3) quantas têm esse branco ANTES do '+' (o caso da 605)
SELECT 'phone_branco_exotico_antes_do_mais' AS k, count(*)::bigint AS n FROM workers
 WHERE phone ~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*\+'
   AND phone !~ '^ *\+';

-- (4) quantas LINHAS MUDARIAM (phone_normalized gravado ≠ o que a função da 605 devolveria). Reimplementa o ramo novo da função em SQL puro
--     (a função em prd ainda é a 603): esperado = 'phone_branco_exotico_antes_do_mais' ∩ dígitos não começam com 54 ∩ ≠ do valor gravado.
SELECT 'mudariam' AS k, count(*)::bigint AS n FROM workers
 WHERE phone ~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*\+'
   AND phone !~ '^ *\+'
   AND regexp_replace(phone, '[^0-9]', '', 'g') <> ''
   AND regexp_replace(phone, '[^0-9]', '', 'g') NOT LIKE '54%'
   AND phone_normalized IS DISTINCT FROM regexp_replace(phone, '[^0-9]', '', 'g');
-- (5) dessas, quantas são fichas VERIFICADAS vivas — se > 0 a 605 ABORTA (RAISE EXCEPTION) e é preciso decidir antes do merge
SELECT 'mudariam_e_verificadas' AS k, count(*)::bigint AS n FROM workers
 WHERE phone ~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*\+'
   AND phone !~ '^ *\+'
   AND regexp_replace(phone, '[^0-9]', '', 'g') <> ''
   AND regexp_replace(phone, '[^0-9]', '', 'g') NOT LIKE '54%'
   AND phone_normalized IS DISTINCT FROM regexp_replace(phone, '[^0-9]', '', 'g')
   AND phone_verified_normalized IS NOT NULL AND phone_verified_normalized = phone_normalized AND merged_into_id IS NULL;
-- (6) divergência total hoje (função em prd × coluna gravada) — controle; esperado 0 antes da 605
SELECT 'diverge_da_coluna_hoje' AS k, count(*)::bigint AS n FROM workers WHERE phone_normalized IS DISTINCT FROM normalize_phone_ar(phone);

ROLLBACK;
