-- Migration 603: normalize_phone_ar aceita número internacional com '+' (change app-prestador-entrada-e-celular-internacional, DS-6)
--
-- PROBLEMA: normalize_phone_ar (219) prefixa '549' a qualquer número de 10 dígitos. Um estrangeiro gravado como '+6421234567'
-- (10 dígitos totais) virava '5496421234567' em workers.phone_normalized (coluna GERADA) e na comparação de fn_worker_phone_is_verified (594).
-- SOLUÇÃO (a mais estreita): UM ramo novo logo depois do cálculo de `digits`: raw com '+' à frente (após btrim) e dígitos que NÃO começam
-- com '54' → devolve só os dígitos. Qualquer outra entrada (sem '+', com '+54', BR '+55…') segue EXATAMENTE como na 219. Espelho TS:
-- `normalizePhoneAR` (src/shared/utils/phoneNormalization.ts); o teste Migration603NormalizePhoneInternacional.e2e.test.ts compara os dois.
--
-- DONOS (D514): `workers.phone` é o fato; `phone_normalized` é DERIVADO (coluna gerada de normalize_phone_ar) — nenhuma coluna nova, nenhum
-- valor gravado à mão. `fn_worker_phone_is_verified` e `fn_worker_missing_fields_of` NÃO mudam (leem a mesma função).
-- NULLs: phone NULL/'' → phone_normalized NULL ("ficha sem telefone"), como na 219; esta migration não muda isso.
-- Vigência: a prova de posse (phone_verified_normalized) segue valendo enquanto = normalize_phone_ar(phone) (594); inalterada para tudo que não é '+' não-54.
--
-- COLUNA GERADA STORED: trocar o corpo da função IMMUTABLE NÃO recalcula as linhas já gravadas. O bloco DO abaixo realinha as linhas cujo valor
-- gravado difere do que a função nova devolve (medido em prd em 01/12/2026: 0 linhas), com `UPDATE … SET phone = phone` (recalcula coluna e índices).
-- PROTEÇÃO: se alguma ficha VERIFICADA (phone_verified_normalized = phone_normalized, viva) tem valor divergente, a migration ABORTA (RAISE
-- EXCEPTION): nenhuma verificada muda de normalização em silêncio; o runner envolve em BEGIN/COMMIT, então a função antiga permanece e a revisão
-- anterior segue servindo. O RAISE NOTICE traz só contagens (nenhum telefone).
-- update_workers_updated_at é desligado SÓ neste UPDATE (realinhar coluna derivada não é edição da ficha; precedente 594:121-125; enlite_app é dono).
--
-- Colisão: idx_workers_phone_unique é único sobre `phone` BRUTO (não muda aqui). phone_normalized não tem índice único; uq_workers_phone_verified_now
-- (único em phone_verified_normalized quando = phone_normalized) nunca une estrangeiro (não começa com '549'/'55…13') a argentino.
--
-- Roda como `enlite_app` (dono da função e de workers). Idempotente (2x). Sem BEGIN/COMMIT (o runner envolve). SEM GRANT/REVOKE.
-- Rollback: `migrations/pending/ROLLBACK_603_normalize_phone_internacional.sql`.

CREATE OR REPLACE FUNCTION normalize_phone_ar(raw TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
  digits TEXT;
BEGIN
  IF raw IS NULL OR raw = '' THEN
    RETURN NULL;
  END IF;

  -- Remove todos os não-dígitos (inclui '+', espaços, hífens)
  digits := regexp_replace(raw, '[^0-9]', '', 'g');

  IF digits = '' THEN
    RETURN NULL;
  END IF;

  -- NOVO (603): '+' explícito e DDI diferente de 54 = E.164 de outro país → dígitos como estão (sem '549')
  IF left(btrim(raw), 1) = '+' AND digits NOT LIKE '54%' THEN
    RETURN digits;
  END IF;

  -- 10 dígitos → falta país + móvel → prepend '549'
  IF length(digits) = 10 THEN
    RETURN '549' || digits;
  END IF;

  -- 11 dígitos começando com '54' → falta o '9' → '549' + rest
  IF length(digits) = 11 AND digits LIKE '54%' THEN
    RETURN '549' || substr(digits, 3);
  END IF;

  -- 12 dígitos começando com '54' mas não '549' → idem
  IF length(digits) = 12 AND digits LIKE '54%' AND digits NOT LIKE '549%' THEN
    RETURN '549' || substr(digits, 3);
  END IF;

  -- 13 dígitos começando com '549' → já canônico
  IF length(digits) = 13 AND digits LIKE '549%' THEN
    RETURN digits;
  END IF;

  -- Comprimentos incomuns (8, 9, 14+): retorna dígitos sem formatação
  RETURN digits;
END;
$$;

COMMENT ON FUNCTION normalize_phone_ar(TEXT) IS
  'Espelha normalizePhoneAR (src/shared/utils/phoneNormalization.ts). '
  'Normaliza telefones argentinos para o formato canônico 549XXXXXXXXXX. '
  'Com ''+'' à frente e DDI diferente de 54 (E.164 de outro país) devolve só os dígitos, sem prefixar 549 (603). '
  'Retorna NULL para entrada vazia/nula. IMMUTABLE e PARALLEL SAFE — '
  'pode ser usada em colunas geradas e índices.';

-- ── Realinhamento protegido da coluna gerada ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_div bigint;
  v_ver bigint;
  v_rest bigint;
BEGIN
  SELECT count(*),
         count(*) FILTER (WHERE w.phone_verified_normalized IS NOT NULL
                            AND w.phone_verified_normalized = w.phone_normalized
                            AND w.merged_into_id IS NULL)
    INTO v_div, v_ver
    FROM workers w
   WHERE w.phone_normalized IS DISTINCT FROM normalize_phone_ar(w.phone);

  RAISE NOTICE 'migration 603: % fichas com phone_normalized divergente da função nova; % verificadas entre elas', v_div, v_ver;

  IF v_ver > 0 THEN
    RAISE EXCEPTION 'migration 603 abortada: % ficha(s) VERIFICADA(S) mudariam de normalização (nenhuma foi alterada)', v_ver;
  END IF;

  IF v_div > 0 THEN
    ALTER TABLE workers DISABLE TRIGGER update_workers_updated_at;
    UPDATE workers SET phone = phone WHERE phone_normalized IS DISTINCT FROM normalize_phone_ar(phone);
    ALTER TABLE workers ENABLE TRIGGER update_workers_updated_at;

    SELECT count(*) INTO v_rest FROM workers WHERE phone_normalized IS DISTINCT FROM normalize_phone_ar(phone);
    IF v_rest <> 0 THEN
      RAISE EXCEPTION 'migration 603: % ficha(s) seguem divergentes depois do realinhamento', v_rest;
    END IF;
  END IF;
END $$;
