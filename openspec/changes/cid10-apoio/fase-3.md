# Fase 3 — Busca e leitura do equivalente (backend)

**Consulta:** F2, F6, F7, F14, F15; design §5 e §6. **Útil sozinha:** a clínica acha qualquer código/título CID-10 (não só F).
**Passo 0 — a premissa:** "a lista de termos do teste de 04/11 é recuperável". Medir ANTES: obter a lista (⚑6: o diário diz 8, o pedido diz 9) e
rodar cada termo contra a busca ATUAL (baseline). **Se cair** (lista não recuperável): o Gabriel fornece a lista; sem ela a Fase 4 não abre.

**O que implementa:** (a) ramos CID-10 em `IcdCatalogTerminology.ts` (código, título, inclusão se existir) via `v_icd10_icd11_current`;
(b) `icd10EquivalentsOf(icd11Code)` em `TerminologyPort`, em `IcdCatalogTerminology` e em `InMemoryTerminology`; (c) o `--promote` do ingestor
imprime a contagem de `v_icd_mapping_orphans` (informativo; bloquear é ⚑5); (d) i18n es/pt-BR dos rótulos de §5. O ramo de `icd_synonyms`
**continua** (DF-9). Sem UI.
**Termina quando:**
1. Teste de integração com banco: buscar `F84.0` devolve `6A02.Z` entre as entidades, com a regra de §5 (`many_to_one`, "aproximado").
2. Buscar `F70`, `F20.0` e 3 códigos de OUTROS capítulos (ex. `I10`, `J45.9`, `E11`) devolve a entidade CID-11 mapeada.
3. Os termos do teste de 04/11 (baseline do Passo 0) continuam OK: todos, com a saída colada, e2e de API sem mock.
4. Trocar o adaptador por `InMemoryTerminology` e a suíte do módulo `terminology` segue verde (`jest --maxWorkers=2 src/modules/terminology`).
5. Sabotagem: remover o ramo CID-10 → o teste 1 fica VERMELHO; restaurar de `cp` → verde, mesma contagem.
6. Simular promote: apontar `is_current` para um release de teste sem um código mapeado e conferir que o mapa permanece e o órfão é contado.
**Fechamento — guardian:** 1, 3 e 4 colados + `gh pr checks` do PR único (Fases 0-3).
**Rollback:** `git revert` do PR (aditivo; ramo de sinônimos intacto, nada foi removido).
