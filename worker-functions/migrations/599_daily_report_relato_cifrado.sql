-- 599 — reporte diário: o relato do informe passa a ser gravado CIFRADO por campo (change reporte-diario-pendente-om-cifra, DF-4/DC-10).
--
-- Padrão de `conversation_messages.body_encrypted` (459): `KMSEncryptionService.encrypt`, chave `worker-data-key`, chamada direta.
-- Um dono por conceito (modelar-dado): "o relato do informe" = UMA das duas colunas, nunca as duas, nunca nenhuma:
--   · narrative_encrypted  = informe NOVO (cifrado no app antes do INSERT);
--   · narrative            = informe LEGADO (gravado em claro antes desta migration). As linhas legadas FICAM em claro: o trigger de
--                            imutabilidade (590) proíbe UPDATE e backfill por SQL não tem KMS.
-- O tamanho 1..8000 do relato NOVO passa a ser garantido pelo zod (o banco não vê o texto claro); o CHECK de tamanho segue valendo para o legado.
-- Sem backfill; a coluna `narrative` NÃO é removida.
--
-- Aditiva e idempotente (IF NOT EXISTS / DROP IF EXISTS / CREATE OR REPLACE). O runner envolve em transação.
-- Rollback: migrations/pending/ROLLBACK_599_daily_report_relato_cifrado.sql (só serve se NENHUM informe cifrado existir; depois, conserto para frente).

ALTER TABLE daily_reports ADD COLUMN IF NOT EXISTS narrative_encrypted TEXT NULL;
ALTER TABLE daily_reports ALTER COLUMN narrative DROP NOT NULL;

-- Tamanho do relato em claro (só o legado): NULL passa, o XOR abaixo é quem exige que exista um dos dois.
ALTER TABLE daily_reports DROP CONSTRAINT IF EXISTS daily_reports_narrative_len;
ALTER TABLE daily_reports ADD CONSTRAINT daily_reports_narrative_len
  CHECK (narrative IS NULL OR char_length(btrim(narrative)) BETWEEN 1 AND 8000);

-- Exatamente um dos dois: nem os dois nulos, nem os dois preenchidos.
ALTER TABLE daily_reports DROP CONSTRAINT IF EXISTS daily_reports_narrative_um;
ALTER TABLE daily_reports ADD CONSTRAINT daily_reports_narrative_um
  CHECK ((narrative IS NULL) <> (narrative_encrypted IS NULL));

-- INSERT com texto em claro é recusado. A mensagem NUNCA cita o texto (dado clínico): só o código da regra.
CREATE OR REPLACE FUNCTION fn_599_narrative_so_cifrada()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.narrative IS NOT NULL THEN
    RAISE EXCEPTION 'daily_report_narrative_em_claro: relato novo só entra cifrado (narrative_encrypted)' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_599_narrative_so_cifrada ON daily_reports;
CREATE TRIGGER trg_599_narrative_so_cifrada
  BEFORE INSERT ON daily_reports
  FOR EACH ROW EXECUTE FUNCTION fn_599_narrative_so_cifrada();

COMMENT ON COLUMN daily_reports.narrative_encrypted IS
  'DADO CLÍNICO IDENTIFICÁVEL cifrado via KMSEncryptionService (mesmo padrão de conversation_messages.body_encrypted) — NUNCA em log/erro/métrica/prompt/GBrain. '
  'NOT NULL ⇔ informe novo (o texto só sai decifrado com daily_report_narrative:read). NULL ⇔ informe legado: o texto está em `narrative`. '
  'Exatamente um dos dois é NULL (daily_reports_narrative_um). O tamanho 1..8000 do relato novo é garantido pelo zod: o banco não vê o claro.';
COMMENT ON COLUMN daily_reports.narrative IS
  'DADO CLÍNICO IDENTIFICÁVEL em claro, SÓ LEGADO (informe anterior à 599; 1..8000 após trim). NUNCA em log/erro. NULL ⇔ informe novo: o relato está em narrative_encrypted. '
  'INSERT com texto em claro é recusado pelo trigger trg_599_narrative_so_cifrada (23514). Sai só com daily_report_narrative:read.';
