# Fase 2 — Carga (gerador + migration de dados)

**Consulta:** F3-F5, F8-F13; resultado da Fase 0. **Insumo antes do consumidor:** a Fase 3 só lê o que esta fase carregou.
**Passo 0 — a premissa:** "o gerador reproduz as contagens medidas". Medir ANTES: rodar o gerador em modo dry-run (imprime contagens, não escreve
SQL) e comparar com F3 (11.243 categorias; 11.162 com destino), F4 (13.861 linhas) e F5 (17.919 linhas; 36 `No Mapping`).
**Se cair:** a diferença vira fato novo (F23+) e o contrato da T101 é revisto ANTES de gerar.

**O que implementa:** gerador `worker-functions/scripts/icd10-catalog/` (funções puras, no molde de `scripts/icd11-ingest/cie10-synonyms.ts`:
fontes lidas de arquivo, nada de memória) e as migrations GERADAS: (a) `icd10_categories` (+ inclusões se P6 passou), (b) `icd10_icd11_mappings`
(os dois sentidos). Idempotente (`ON CONFLICT DO NOTHING`), NOTICE com esperadas × inseridas, e `RAISE EXCEPTION` se inseridas = 0 numa base que TEM
catálogo. Tamanho: medir o `.sql`; se passar de 5 MB, quebrar por capítulo (ainda uma migration por arquivo).
**Termina quando:**
1. `psql -tAc "SELECT count(*) FROM terminology.icd10_categories WHERE kind='category'"` = `11243` (ou o número da Fase 0 se P3 o alterar).
2. `SELECT direction, count(*) FROM terminology.icd10_icd11_mappings GROUP BY 1` = as contagens do dry-run (10→11 e 11→10), e `WHERE icd10_code IS NULL` = `36`.
3. Reaplicar a migration não muda nenhuma contagem (idempotência).
4. `SELECT count(*) FROM terminology.v_icd_mapping_orphans` colado com o valor (P5), e a explicação do que são.
5. Nenhum texto clínico/PII: as fontes são catálogo público; `grep -ci 'paciente' <migration>` = 0.
6. Sabotagem: apagar uma linha do arquivo fonte → o dry-run acusa a diferença de contagem.
**Fechamento — guardian:** 1, 2 e 3 colados.
**Rollback:** `DELETE FROM terminology.icd10_icd11_mappings WHERE created_by LIKE '…'; DELETE FROM terminology.icd10_categories WHERE created_by LIKE '…';` (a origem marcada por linha permite).
