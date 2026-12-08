-- ROLLBACK_605_normalize_phone_trim_igual_ts.sql — par de rollback da migration 605. Só documentação; NÃO é aplicado pelo runner.
-- Restaura o corpo de normalize_phone_ar da 603 (`left(btrim(raw), 1) = '+'`: só espaço U+0020 conta antes do '+') e realinha a coluna gerada.
-- ATENÇÃO: depois do rollback, '<TAB/NBSP/…>+<10 dígitos>' volta a ser normalizado com '549' na frente; se a ficha estava verificada, a prova
-- (phone_verified_normalized) deixa de bater e ela volta a "não verificada" — o NOTICE abaixo conta quantas.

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

  -- (603) '+' explícito e DDI diferente de 54 = E.164 de outro país → dígitos como estão (sem '549')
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

DO $$
DECLARE
  v_div bigint;
  v_ver bigint;
BEGIN
  SELECT count(*),
         count(*) FILTER (WHERE phone_verified_normalized IS NOT NULL AND phone_verified_normalized = phone_normalized AND merged_into_id IS NULL)
    INTO v_div, v_ver
    FROM workers WHERE phone_normalized IS DISTINCT FROM normalize_phone_ar(phone);
  RAISE NOTICE 'rollback 605: % fichas realinhadas; % verificadas entre elas (voltam a não verificadas)', v_div, v_ver;
  IF v_div > 0 THEN
    ALTER TABLE workers DISABLE TRIGGER update_workers_updated_at;
    UPDATE workers SET phone = phone WHERE phone_normalized IS DISTINCT FROM normalize_phone_ar(phone);
    ALTER TABLE workers ENABLE TRIGGER update_workers_updated_at;
  END IF;
END $$;
