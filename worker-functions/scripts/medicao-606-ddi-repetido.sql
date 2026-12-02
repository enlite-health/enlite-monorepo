-- medicao-606-ddi-repetido.sql — QUANTAS fichas a migration 606 corrigiria (e quantas pularia), só CONTAGENS. Nenhum telefone sai daqui.
-- Uso (somente leitura, VERBOSITY terse: o DETAIL de erro do psql ecoaria a linha):  psql -v VERBOSITY=terse -f scripts/medicao-606-ddi-repetido.sql
-- Rodar ANTES do deploy da 606 (esperado hoje: ~52 candidatas) e DEPOIS (esperado: corrigiveis = 0).
-- A mesma regra da migration; se uma mudar, a outra muda junto (o e2e Migration606 trava a migration, esta é o espelho de leitura).
\set VERBOSITY terse
BEGIN READ ONLY;

WITH cand AS (
  SELECT w.id, w.created_at, w.merged_into_id, w.phone_verified_normalized, w.phone_encrypted, w.whatsapp_phone_encrypted,
         regexp_replace(w.phone, '[^0-9]', '', 'g') AS d
    FROM workers w
   WHERE regexp_replace(w.phone, '[^0-9]', '', 'g') ~ '^(54954|5454)'
), alvo AS (
  SELECT c.*,
         CASE WHEN c.d LIKE '549549%' THEN '549' || substr(c.d, 7)
              WHEN c.d LIKE '54954%'  THEN '549' || substr(c.d, 6)
              ELSE normalize_phone_ar('54' || substr(c.d, 5)) END AS novo,
         CASE WHEN c.d LIKE '549549%' THEN 'p549549' WHEN c.d LIKE '54954%' THEN 'p54954' ELSE 'p5454' END AS padrao
    FROM cand c
), cls AS (
  SELECT a.*,
         a.novo ~ '^549(11|[23][0-9])[0-9]{8}$' AS valido,
         EXISTS (SELECT 1 FROM workers o WHERE o.phone = a.novo AND o.id <> a.id) AS col_phone,
         EXISTS (SELECT 1 FROM workers o WHERE o.merged_into_id IS NULL AND o.id <> a.id AND o.phone_normalized = a.novo) AS col_viva,
         count(*) OVER (PARTITION BY a.novo) AS mesmo_destino
    FROM alvo a WHERE a.merged_into_id IS NULL
)
SELECT
  (SELECT count(*) FROM cand)                                                           AS padrao_total,
  (SELECT count(*) FROM cand WHERE merged_into_id IS NOT NULL)                          AS ignoradas_mescladas,
  count(*)                                                                              AS vivas,
  count(*) FILTER (WHERE padrao = 'p54954')                                             AS vivas_p54954,
  count(*) FILTER (WHERE padrao = 'p5454')                                              AS vivas_p5454,
  count(*) FILTER (WHERE padrao = 'p549549')                                            AS vivas_p549549,
  count(*) FILTER (WHERE phone_verified_normalized IS NOT NULL)                         AS verificadas_aborta_se_maior_que_0,
  count(*) FILTER (WHERE NOT valido)                                                    AS puladas_invalido,
  count(*) FILTER (WHERE valido AND col_phone)                                          AS puladas_colisao_phone_exato,
  count(*) FILTER (WHERE valido AND NOT col_phone AND col_viva)                         AS puladas_colisao_ficha_viva,
  count(*) FILTER (WHERE valido AND NOT col_phone AND NOT col_viva AND mesmo_destino > 1) AS entre_si_mesmo_destino_pelo_menos_1_pulada,
  count(*) FILTER (WHERE valido AND NOT col_phone AND NOT col_viva)                     AS corrigiveis_maximo,
  count(*) FILTER (WHERE phone_encrypted IS NOT NULL OR whatsapp_phone_encrypted IS NOT NULL) AS com_copia_cifrada_nao_tocada
FROM cls;

SELECT relforcerowsecurity AS rls_forcada_em_workers FROM pg_class WHERE oid = 'workers'::regclass;

ROLLBACK;
