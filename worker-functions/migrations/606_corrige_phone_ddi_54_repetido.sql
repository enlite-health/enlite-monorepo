-- Migration 606: corrige o telefone de worker gravado com o DDI 54 REPETIDO (data-fix; nenhuma estrutura nova)
--
-- PROBLEMA: o cadastro antigo deixava `fromAr` aceitar '549' + '54…' (corrigido no PR enlite-monorepo#966). Resultado em workers.phone:
-- dígitos '549' '54' + nacional, '5454' + nacional, ou '549549' + nacional. Medido em prd em 02/12/2026 (só contagens): 48 / 2 / 2 fichas,
-- todas vivas, 0 verificadas. Nenhuma recebe OTP hoje (Twilio 60200), e o número gravado nunca é o que a pessoa digitou.
--
-- REGRA (só nos dígitos; o resultado é gravado como o resto do código grava AR: 13 dígitos '549' + nacional, sem '+', = normalizePhoneAR):
--   '549549' + resto → '549' + resto            (testada PRIMEIRO: também começa com '54954')
--   '54954'  + resto → '549' + resto            (= '549' + '54' + resto → '549' + resto)
--   '5454'   + resto → '54' + resto, e depois a MESMA normalização AR (normalize_phone_ar) → '549' + nacional
-- O resultado SÓ é aplicado se for AR válido: 13 dígitos '549' + 10 nacionais com área '11' | '2x' | '3x' (mesma regra do app,
-- EntradaDoCelular). Nenhum código de área AR começa por 5 — por isso um número AR legítimo nunca casa com os 3 padrões.
-- Senão NÃO toca a linha: fica contada no NOTICE por motivo (só contagens, nenhum telefone).
--
-- GUARDAS (nenhuma mexe em valor bom):
--   · só fichas vivas (merged_into_id IS NULL); as mescladas com o padrão só entram na contagem;
--   · ficha com o padrão e phone_verified_normalized NOT NULL → RAISE EXCEPTION, nada muda (o runner envolve em BEGIN/COMMIT, como a 603);
--   · colisão: o destino já é o `phone` bruto de OUTRA ficha qualquer (idx_workers_phone_unique vale para TODAS as linhas, mescladas
--     inclusive), ou é o phone_normalized de OUTRA ficha viva → NÃO toca, conta. Duas fichas que corrigiriam para o MESMO destino: a mais
--     antiga (created_at, id) é corrigida; a outra vira colisão (o loop é linha a linha, então a 2ª já enxerga a 1ª).
--
-- DONOS (D514): `workers.phone` é o fato; `phone_normalized` é DERIVADO (coluna gerada de normalize_phone_ar) e recalcula sozinho no UPDATE;
-- phone_verified_* NÃO muda (todas as tocadas são não verificadas). update_workers_updated_at é desligado SÓ neste UPDATE (corrigir o dado
-- de um defeito nosso não é edição da ficha; precedente 603/594; enlite_app é dono). Nenhum outro gatilho de workers dispara em UPDATE de phone.
--
-- TRILHA: não existe tabela de histórico de troca de telefone que o código use (worker_profile_changes_audit é do Luz/triage e o código
-- nunca grava field_name='phone'; worker_admin_audit_log é de ação de admin). Não criei tabela de PII nova: ver LISTA do PR.
-- NÃO REVERSÍVEL: o valor antigo não é guardado em lugar nenhum (ver migrations/pending/ROLLBACK_606_corrige_phone_ddi_54_repetido.sql).
--
-- Limites: phone_encrypted / whatsapp_phone_encrypted (KMS) e cópias em terceiros (Ana Care, Twilio, Chatwoot) NÃO são tocados — SQL não decifra.
-- Idempotente (2ª execução: corrigidas=0). Sem BEGIN/COMMIT (o runner envolve). SEM GRANT/REVOKE/DROP. Roda como `enlite_app` (dono de workers).

DO $$
DECLARE
  r              record;
  v_novo         text;
  v_gravado      text;
  v_cand         bigint;
  v_ver          bigint;
  v_naoviva      bigint;
  v_rls_forcada  boolean;
  v_corrigidas   bigint := 0;
  v_invalidas    bigint := 0;
  v_col_phone    bigint := 0;
  v_col_viva     bigint := 0;
BEGIN
  SELECT relforcerowsecurity INTO v_rls_forcada FROM pg_class WHERE oid = 'workers'::regclass;

  SELECT count(*) FILTER (WHERE merged_into_id IS NULL),
         count(*) FILTER (WHERE merged_into_id IS NULL AND phone_verified_normalized IS NOT NULL),
         count(*) FILTER (WHERE merged_into_id IS NOT NULL)
    INTO v_cand, v_ver, v_naoviva
    FROM workers
   WHERE regexp_replace(phone, '[^0-9]', '', 'g') ~ '^(54954|5454)';

  IF v_ver > 0 THEN
    RAISE EXCEPTION 'migration 606 abortada: % ficha(s) VERIFICADA(S) com DDI 54 repetido (nenhuma foi alterada)', v_ver;
  END IF;

  IF v_cand > 0 THEN
    ALTER TABLE workers DISABLE TRIGGER update_workers_updated_at;

    FOR r IN
      SELECT id, d
        FROM (SELECT id, created_at, regexp_replace(phone, '[^0-9]', '', 'g') AS d
                FROM workers WHERE merged_into_id IS NULL) w
       WHERE d ~ '^(54954|5454)'
       ORDER BY created_at, id
    LOOP
      v_novo := CASE
        WHEN r.d LIKE '549549%' THEN '549' || substr(r.d, 7)
        WHEN r.d LIKE '54954%'  THEN '549' || substr(r.d, 6)
        ELSE normalize_phone_ar('54' || substr(r.d, 5))
      END;

      IF v_novo !~ '^549(11|[23][0-9])[0-9]{8}$' THEN
        v_invalidas := v_invalidas + 1;
      ELSIF EXISTS (SELECT 1 FROM workers o WHERE o.phone = v_novo AND o.id <> r.id) THEN
        v_col_phone := v_col_phone + 1;
      ELSIF EXISTS (SELECT 1 FROM workers o WHERE o.merged_into_id IS NULL AND o.id <> r.id AND o.phone_normalized = v_novo) THEN
        v_col_viva := v_col_viva + 1;
      ELSE
        UPDATE workers SET phone = v_novo WHERE id = r.id RETURNING phone_normalized INTO v_gravado;
        IF v_gravado IS DISTINCT FROM v_novo THEN
          RAISE EXCEPTION 'migration 606: phone_normalized de uma ficha não bateu com o valor corrigido (nenhuma foi alterada)';
        END IF;
        v_corrigidas := v_corrigidas + 1;
      END IF;
    END LOOP;

    ALTER TABLE workers ENABLE TRIGGER update_workers_updated_at;
  END IF;

  RAISE NOTICE 'migration 606: candidatas=% corrigidas=% puladas_invalido=% puladas_colisao_phone_exato=% puladas_colisao_ficha_viva=% ignoradas_mescladas=% rls_forcada=%',
    v_cand, v_corrigidas, v_invalidas, v_col_phone, v_col_viva, v_naoviva, v_rls_forcada;
END $$;
