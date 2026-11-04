# Tasks — cid10-apoio

> Índice. Detalhe (Passo 0, se cair, rollback) em `fase-N.md`; restrições em `fatos-medidos.md`; contrato em `design.md`.
> Molde: `.claude/templates/spec-template.md` §10-§11 do ebrain. Cada task: modelo declarado, irmã de verificação em haiku, "termina quando" com comando.
> **Nada daqui executa antes do "vai" do Gabriel nos ⚑1, ⚑2 e ⚑7.** Esta change é só planejamento (sem migration, sem código, sem PR).

## Orquestração

**Worktree de execução:** `repos/_worktrees/cid10-apoio` (nova, de `origin/main` no dia; esta é só a worktree da spec). Toda Evidência começa com
`git -C <worktree> rev-parse HEAD`. Stack e2e: projeto docker próprio (`-p e2ecid10`), **uma stack viva por vez**.
**Regras gerais:** commit com pathspec, nunca `git add -A` · sabotagem por `cp X X.bak` → sabota → VERMELHO → `cp X.bak X` → verde com a mesma contagem,
nunca `git checkout --` · local roda só o teste tocado, `--maxWorkers=2` (suíte e cobertura são do CI) · proibido: `git push` (salvo task de entrega),
merge, prd, PII ou texto clínico em teste/fixture/log, escrita em `public.*` · `gh` com `GH_TOKEN` da conta pessoal · achado novo vai ao bloco **LISTA**
da Evidência, nunca ao diff · retorno parcial permitido, chute proibido.

| onda | tasks | ⚙ | depende de |
|---|---|---|---|
| 0 | T001, T002, T003 | não (leitura) | — |
| 1 | T004, T005 | não | onda 0 |
| 2 | T101 → T102 | sim (banco) | onda 1, ⚑1, ⚑2 |
| 3 | T201, T202 | sim, lote de 2 | T102 |
| 4 | T301 → T304 | sim | T202 |
| 5 | T305 | não | T304 |

## Fase 0 — Medir (fecha quando: F17-F22 no `fatos-medidos.md`)
- [ ] T001 [sonnet] P1+P3: amostra fixa de 60 códigos (seed 42) do PDF OPS × página; concentração das divergências por capítulo
  - termina quando: `fatos-medidos.md` ganha F17 (acertos/60 por capítulo) e F18 (capítulos das 338 divergências) · não fazer: parse novo, só medir
- [ ] T002 [sonnet] P2+P6: localizar DEIS/OPS alternativa (`curl -sI`) e piloto de extração de `Incluye:` no capítulo V, 20 categorias conferidas à mão
  - termina quando: F19 (fonte DEIS: URL e status HTTP, ou `[NÃO SEI]` com o que mediria) e F20 (X/20 inclusões certas)
- [ ] T003 [sonnet] P4+P5: na réplica local de prd, só contagem: duplicata de `code` por release; cobertura dos códigos de destino do mapa no release corrente
  - termina quando: F21 e F22 com o comando e a prova de que a consulta acusaria (duplicata plantada em tabela de teste) · não fazer: trazer linha ou texto para o contexto (`VERBOSITY terse`)
- [ ] T004 [haiku] Verificar T001-T003: `grep -cE '^\| F(1[7-9]|2[0-2]) ' openspec/changes/cid10-apoio/fatos-medidos.md` → `6`; cada um tem comando
- [ ] T005 [opus] Fechar a Fase 0: com F17-F22, declarar por escrito P1/P4/P5/P6 "passou/caiu" e ajustar o desenho se algum caiu (`MODELO: opus — síntese e veredito`)
  - termina quando: 4 vereditos escritos no topo do `fase-0.md`; se P5 caiu, a spec PARA e volta ao Gabriel

## Fase 1 — Estrutura (fecha quando: DDL aplica limpo e as constraints barram a duplicata)
- [ ] T101 ⚙ [sonnet] Escrever a migration de estrutura a partir de design §3-§4 (tabelas, COMMENTs, CHECKs, UNIQUEs, GRANT, 3 views)
  - arquivos: `worker-functions/migrations/<N>_terminology_icd10_estrutura.sql` · proibidos: qualquer migration existente, `public.*`
  - entrada: design §2, §3, §4 · resultado T005
  - termina quando: `node scripts/run-migrations-docker.js` rc 0 em base limpa E em base com a 560; `\d terminology.icd10_icd11_mappings` lista UNIQUE + 2 CHECKs · sabotagem: remover o UNIQUE deixa o teste da T102 VERMELHO
  - verifica: T102
- [ ] T102 [haiku] Verificar T101: rodar as 2 aplicações, colar `\d`, inserir duplicata → `23505`, `direction='x'` → `23514`, e `COMMENT` com `No Mapping`; conferir a contagem de testes após restaurar de `cp`

## Fase 2 — Carga (fecha quando: contagens do dry-run = contagens do banco)
- [ ] T201 ⚙ [sonnet] Gerador `worker-functions/scripts/icd10-catalog/` (funções puras + dry-run) com teste unitário sobre fixture de 20 linhas
  - termina quando: dry-run imprime 11.243 / 13.861 / 17.919 / 36 (F3-F5) sobre os arquivos reais · sabotagem: apagar uma linha da fonte muda a contagem
  - não fazer: tocar `scripts/icd11-ingest/` · verifica: T203
- [ ] T202 ⚙ [sonnet] Gerar as migrations de dados (categorias; mapas dos dois sentidos) com NOTICE esperadas × inseridas e exceção se zero em banco com catálogo
  - termina quando: contagens 1-3 do `fase-2.md` coladas; reaplicar não muda nada · verifica: T203
- [ ] T203 [haiku] Verificar T201-T202: os 4 comandos do `fase-2.md` "Termina quando" 1-4, saída literal, comparar com o dry-run

## Fase 3 — Busca e equivalente (fecha quando: termos do 04/11 continuam OK e F84.0 acha 6A02.Z)
- [ ] T301 [sonnet] Contrato: `icd10EquivalentsOf` no `TerminologyPort` + `InMemoryTerminology` + tipo da regra de exibição (design §5) · termina quando: `tsc --noEmit` rc 0 e o teste do InMemory cobre os 6 `kind` · verifica: T304
- [ ] T302 ⚙ [sonnet] Ramos CID-10 em `IcdCatalogTerminology.ts` via `v_icd10_icd11_current` (sem remover o ramo de sinônimos)
  - termina quando: teste de integração `F84.0 → 6A02.Z (many_to_one)` e 3 códigos de outros capítulos verdes · sabotagem: remover o ramo deixa VERMELHO · verifica: T304
- [ ] T303 [sonnet] `--promote` imprime órfãos; i18n es/pt-BR dos rótulos · termina quando: teste do promote simulado (fase-3 critério 6) verde; `grep` de texto fixo fora de i18n = 0 · verifica: T304
- [ ] T304 [haiku] Verificar T301-T303 e rodar o baseline do Passo 0 contra o novo caminho: cada termo, saída literal, e `jest --maxWorkers=2 src/modules/terminology`
- [ ] T305 [opus] Gate `revisao-pr` (subagente, modo fecho) no PR ÚNICO das Fases 0-3 — `MODELO: opus — veredito`; e `bin/medir-delegacao.py` colado

## Fase 4 — CONDICIONAL: retirar as 686 (só com a Fase 3 em prd ≥ 7 dias; PR próprio)
- [ ] T401 [haiku] Passo 0 em prd, só contagem: dos 343+343, quantos o ramo novo acha sem `icd_synonyms` · termina quando: número colado; se < 343 cada, a fase PARA
- [ ] T402 ⚙ [sonnet] Migration de retirada + restaurar o COMMENT da 323 + NOTICE com 686 · termina quando: critérios 1-3 do `fase-4.md` · verifica: T403
- [ ] T403 [haiku] Verificar a régua: termos do 04/11 pós-delete, contagens antes/depois coladas · cláusula de reversão se qualquer falhar

## Fase 5 — CONDICIONAL e BLOQUEADA por ⚑3 (UI)
- [ ] T501 [opus] Quando o Gabriel nomear as telas, escrever o "termina quando" por tela (e2e sem mock, feliz + 2 alternativos) e quebrar em tasks · termina quando: `fase-5.md` completo e validado

## Perguntas abertas ⚑ (travam o que está dito)

| ⚑ | pergunta | quem | trava |
|---|---|---|---|
| 1 | OK para AMPLIAR a **D259** ("sem crosswalk CID-11→CIE-10/DSM", decidida para envio à obra social) para uso INTERNO (busca, filtro, comparação)? Com ou sem Marcel | Gabriel | toda a Fase 1 em diante |
| 2 | **Licença 1.2.3** (mapeamento e tradução "não cobertos"): o uso é decisão sua (D260, `lex` fora)? Registrar o OK | Gabriel | Fase 1 em diante |
| 3 | Quais telas filtram por bloco CID-10? A ficha mostra o equivalente CID-10? | Gabriel | Fase 5 inteira |
| 4 | Fonte do título ES: OPS (338 códigos divergem da OMS) aceita? Onde faltar `title_es`, mostrar `title_en` rotulado? | Gabriel | T202 |
| 5 | O `--promote` deve BLOQUEAR quando o novo release deixa código do mapa órfão, ou só avisar (padrão proposto)? Muda a semântica do promote | Gabriel | T303 |
| 6 | Lista exata do teste de 04/11: o diário diz 8/8, o pedido fala em 9 | Gabriel | Passo 0 da Fase 3 e Fase 4 |
| 7 | OK para a exceção à D502: Fases 0-3 num PR único e Fases 4 e 5 em PRs próprios (dependem de prova em prd e de resposta) | Gabriel | Fases 4-5 |
