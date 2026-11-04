# Fase 0 — Medir (não constrói nada)

**Consulta:** F3-F13, F15 (não re-medir o que já está lá; medir só as premissas P1-P6 abaixo).
**Passo 0 — a premissa:** "há fonte oficial acessível do CID-10 completo em ES, de qualidade usável, e o mapa 2025-01 cobre o catálogo 2026-01".
Como medir ANTES de qualquer DDL: P1-P6 abaixo, todas só de leitura. **Se cair:**
- P1 cai (parse OPS ruim fora do F) → `icd10_categories.title_es` nasce só para os capítulos cujo parse passou na amostra e os demais ficam com `title_en`; a Fase 1 não muda.
- P4 cai (`code` repete no release) → a view `v_icd10_icd11_current` devolve todas as entidades do código e a busca agrupa por `code`; muda a T101, não o desenho.
- P5 cai (cobertura < 95% dos códigos de destino) → pára e volta ao Gabriel: o mapa 2025-01 não serve, pede-se o mapa do release 2026-01 à OMS.

**O que implementa:** só `fatos-medidos.md` ampliado (F17+), nenhum arquivo de código.

| P | premissa | como medir (só leitura) |
|---|---|---|
| P1 | parse do PDF OPS fora do capítulo F | sorteio fixo de 60 códigos (seed 42) de capítulos A-Z; comparar título ES parseado × texto da página; reportar acertos/60 por capítulo |
| P2 | existe fonte DEIS Argentina acessível, com inclusões estruturadas | `curl -sI` nas URLs do DEIS/OPS localizadas; se nenhuma sem login, registrar F17 "[NÃO SEI] não localizada" e seguir com a OPS |
| P3 | edição CID-10 do mapa OMS × OPS | já medido (F11: 338 divergentes); medir agora QUAIS capítulos concentram as 293+45 |
| P4 | `code` único por release em `icd_entities` | réplica local de prd (`bin/replica-prd-local.sh`): `SELECT count(*) FROM (SELECT release, code FROM terminology.icd_entities GROUP BY 1,2 HAVING count(*)>1) t;` — **só contagem, e provar que a consulta acusaria** inserindo duplicata numa tabela de teste |
| P5 | cobertura dos `icd11_code` do mapa no release corrente | contar quantos dos 17.256 códigos 11→10 e dos destinos 10→11 existem em `icd_entities` do release corrente |
| P6 | extração de termos de inclusão por categoria | piloto no capítulo V: extrair `Incluye:` por categoria e conferir 20 categorias à mão |

**Termina quando:** `fatos-medidos.md` tem F17-F22 (um por P) com número e comando; P1, P4, P5 e P6 têm veredito "passou/caiu"; nenhuma linha
`[NÃO SEI]` sem o que a mediria.
**Fechamento — guardian:** `grep -cE '^\| F(1[7-9]|2[0-2]) ' openspec/changes/cid10-apoio/fatos-medidos.md` → `6`.
**Rollback:** `git revert <sha>` (só markdown).
