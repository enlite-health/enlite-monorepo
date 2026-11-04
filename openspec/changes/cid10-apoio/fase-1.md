# Fase 1 — Estrutura (DDL de catálogo, mapa e views; sem dados)

**Consulta:** F2, F3, F5, F7, F8; resultado da Fase 0 (P4 decide a forma da view; P6 decide se `icd10_inclusion_terms` nasce).
**Pré-condição dura:** ⚑1 (OK da D259) e ⚑2 (licença) respondidos. Sem eles, a fase não abre.
**Passo 0 — a premissa:** "o DDL da design §3-§4 não colide com `terminology` existente". Medir ANTES: `\dt terminology.*` e
`\dv terminology.*` na réplica local → nenhum nome igual; número da migration = próximo livre em `origin/main` NO DIA (hoje a última é 563; PR aberto
pode ter reservado 564+: `gh pr list --state open --search 'migrations in:files'`). **Se cair:** renomear pelo conceito (D513) e atualizar o design §3.

**O que implementa:** UMA migration de estrutura (`CREATE TABLE IF NOT EXISTS`, `COMMENT` em tabela e coluna com o significado do NULL,
CHECKs, UNIQUEs, `GRANT SELECT` a `enlite_mcp_ro` no molde da 323, as 3 views). Nenhuma linha de dado. Aditiva (CLAUDE.md: nunca dropar).

**Termina quando:**
1. A migration aplica numa base limpa e numa base com a 560 já aplicada, com rc 0 (`node scripts/run-migrations-docker.js`).
2. `psql -c "\d terminology.icd10_icd11_mappings"` mostra as 3 constraints (UNIQUE, CHECK direction, CHECK is_primary).
3. Teste que insere a duplicata `(direction, icd10_code, icd11_code)` e FALHA com `23505`; teste que insere `direction='x'` e falha com `23514`.
4. Sabotagem: remover o UNIQUE → o teste 3 fica VERMELHO; restaurar de `cp` → verde, mesma contagem.
5. `COMMENT ON COLUMN terminology.icd10_icd11_mappings.icd10_code` existe e contém `No Mapping`.
**Fechamento — guardian:** os comandos 1, 2 e 5 colados.
**Rollback:** `DROP VIEW … ; DROP TABLE terminology.icd10_icd11_mappings, terminology.icd10_inclusion_terms, terminology.icd10_categories;` (nasceram vazias, nada depende; ordem inversa de dependência).
