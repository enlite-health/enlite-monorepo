-- Migration 605: normalize_phone_ar tira os MESMOS brancos que o .trim() do JS antes de olhar o '+' (achado 13, change app-prestador-entrada-e-celular-internacional)
--
-- PROBLEMA: a 603 decide "'+' à frente" com `left(btrim(raw), 1) = '+'`. btrim só tira ESPAÇO (U+0020); o espelho TS (`normalizePhoneAR`,
-- src/shared/utils/phoneNormalization.ts → `String(raw).trim().startsWith('+')`) tira todo o conjunto de brancos do JS. Entrada '\t+6421234567'
-- (tab, newline, NBSP…) dá '6421234567' no TS e '5496421234567' no SQL — e o SQL é quem manda: workers.phone_normalized é GENERATED ALWAYS STORED
-- sobre esta função (219:89) e fn_worker_phone_is_verified (594) compara com ela.
-- SOLUÇÃO (a mais estreita): trocar SÓ o teste do '+'. `left(btrim(raw), 1) = '+'` vira `raw ~ '^[<brancos do JS>]*\+'`. Nada mais muda: o resto
-- do corpo é o da 603, linha a linha.
--
-- CONJUNTO (String.prototype.trim = WhiteSpace + LineTerminator, ECMA-262; 25 code points, medido com Node v24 varrendo U+0001..U+10FFFF):
--   U+0009 TAB · U+000A LF · U+000B VT · U+000C FF · U+000D CR · U+0020 SP · U+00A0 NBSP · U+1680 · U+2000..U+200A (11) · U+2028 LS · U+2029 PS ·
--   U+202F · U+205F · U+3000 · U+FEFF (BOM/ZWNBSP).
--   NÃO entram (JS não os trata como branco): U+0085 NEL, U+180E, U+200B ZWSP, U+2060, U+00AD, U+001C..U+001F.
-- O teste Migration605NormalizePhoneTrimIgualTs.e2e.test.ts varre TODOS os code points no Postgres e exige o MESMO conjunto do JS (e a paridade TS×SQL).
--
-- DONOS (D514): `workers.phone` é o fato; `phone_normalized` é DERIVADO (coluna gerada) — nenhuma coluna nova, nada gravado à mão.
-- NULLs: phone NULL/'' → NULL, como na 219/603. Entrada sem '+' à frente, com '+54…' ou sem branco exótico: EXATAMENTE como na 603.
--
-- COLUNA GERADA STORED: trocar o corpo da função IMMUTABLE NÃO recalcula as linhas já gravadas. O bloco DO abaixo é o da 603: realinha as linhas
-- cujo valor gravado difere do que a função nova devolve, com `UPDATE … SET phone = phone` (recalcula coluna e índices).
-- PROTEÇÃO: se alguma ficha VERIFICADA (phone_verified_normalized = phone_normalized, viva) tem valor divergente, a migration ABORTA (RAISE EXCEPTION):
-- nenhuma verificada muda de normalização em silêncio; o runner envolve em BEGIN/COMMIT, então a função antiga permanece. O NOTICE traz só contagens.
-- update_workers_updated_at é desligado SÓ neste UPDATE (realinhar coluna derivada não é edição da ficha; precedente 594:121-125, 603; enlite_app é dono).
--
-- Roda como `enlite_app` (dono da função e de workers). Idempotente (2x). Sem BEGIN/COMMIT (o runner envolve). SEM GRANT/REVOKE.
-- Rollback: `migrations/pending/ROLLBACK_605_normalize_phone_trim_igual_ts.sql`.
-- Numeração: 604 está reservada pelo PR #959; esta vai DEPOIS dele.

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

  -- (603) '+' explícito e DDI diferente de 54 = E.164 de outro país → dígitos como estão (sem '549').
  -- (605) "'+' à frente" = só brancos do JS (.trim()) antes do '+': TAB LF VT FF CR SP NBSP U+1680 U+2000-200A U+2028 U+2029 U+202F U+205F U+3000 U+FEFF
  IF raw ~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*\+' AND digits NOT LIKE '54%' THEN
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
  'Com ''+'' à frente (após os brancos do String.prototype.trim do JS, 605) e DDI diferente de 54 (E.164 de outro país) devolve só os dígitos, sem prefixar 549 (603). '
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

  RAISE NOTICE 'migration 605: % fichas com phone_normalized divergente da função nova; % verificadas entre elas', v_div, v_ver;

  IF v_ver > 0 THEN
    RAISE EXCEPTION 'migration 605 abortada: % ficha(s) VERIFICADA(S) mudariam de normalização (nenhuma foi alterada)', v_ver;
  END IF;

  IF v_div > 0 THEN
    ALTER TABLE workers DISABLE TRIGGER update_workers_updated_at;
    UPDATE workers SET phone = phone WHERE phone_normalized IS DISTINCT FROM normalize_phone_ar(phone);
    ALTER TABLE workers ENABLE TRIGGER update_workers_updated_at;

    SELECT count(*) INTO v_rest FROM workers WHERE phone_normalized IS DISTINCT FROM normalize_phone_ar(phone);
    IF v_rest <> 0 THEN
      RAISE EXCEPTION 'migration 605: % ficha(s) seguem divergentes depois do realinhamento', v_rest;
    END IF;
  END IF;
END $$;
