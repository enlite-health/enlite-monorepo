# Fase 5 (CONDICIONAL — BLOQUEADA) — UI: filtro por bloco CID-10 e equivalente na ficha

**Bloqueada por ⚑3.** O Gabriel falou "filtros, comparações etc." sem nomear tela. Esta spec **não inventa** tela: sem resposta, a fase não existe.
**Só acontece se:** o Gabriel nomear (a) quais telas filtram por bloco CID-10 e/ou (b) se a ficha mostra o equivalente CID-10.
**Passo 0 — a premissa:** "o consumidor existe e quer isto". Medir ANTES: a resposta do Gabriel por escrito + a tela/arquivo atual afetado
(`grep` do filtro hoje). **Se cair:** a fase é descartada e o CID-10 fica só na busca (já útil).
**O que implementa:** (definido depois da resposta; a regra de exibição de design §5 já está fechada, a UI só a consome; e2e de TELA sem mock, feliz + 2 alternativos).
**Termina quando:** (escrito na validação do ⚑3, com comando por tela).
**Rollback:** `git revert` do PR da fase.
