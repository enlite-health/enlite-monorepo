# Fase 4 (CONDICIONAL) — Retirar as 686 linhas de `icd_synonyms`

**Só acontece se:** Fase 3 está em prd há ≥ 7 dias com a régua verde. Não acontecer é **sucesso**, não falha (fica o dado duplicado, sem dano).
**PR próprio** (DF-10). **Consulta:** F1, F15; Fase 3 em prd.
**Passo 0 — a premissa:** "o caminho novo cobre tudo que as 686 cobriam". Medir ANTES, em prd (só contagem): quantos dos 343 códigos CID-10 F e
343 títulos OPS são achados SEM `icd_synonyms` pelo ramo novo. **Se cair** (< 343 cada): a diferença é a lista de lacunas; a fase não roda até a Fase 2
cobri-las.
**O que implementa:** UMA migration: `DELETE FROM terminology.icd_synonyms WHERE created_by IN ('who-icd10to11map:code','ops-cie10-es:title')` +
restaurar o `COMMENT ON TABLE icd_synonyms` da 323 (sem a exceção da 560) + NOTICE com a contagem apagada (esperada 686).
**Termina quando:**
1. Régua de equivalência: todos os termos do teste de 04/11 (lista da Fase 3, T-baseline) continuam OK DEPOIS do delete, e2e de API.
2. `SELECT count(*) FROM terminology.icd_synonyms WHERE created_by IN (…)` = `0`; `SELECT count(*) FROM terminology.icd_synonyms` = o que havia menos 686 (valor colado antes e depois).
3. Sabotagem: reintroduzir 1 linha da origem e conferir que a contagem acusa.
**Cláusula de reversão:** se qualquer termo da régua falhar depois do delete, a fase é **revertida** (rollback abaixo), não ajustada até parecer boa.
**Rollback:** reaplicar a migration 560 (idempotente, `ON CONFLICT DO NOTHING`) — o gerador `scripts/icd11-ingest/cie10-synonyms.ts` segue no repo até a Fase 4 fechar.
