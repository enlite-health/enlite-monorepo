# Proposal — CID-10 como apoio ao CID-11 (filtros, comparação, busca)

> Estado: **rascunho, aguardando validação do Gabriel**. Só planejamento: nenhuma migration, nenhum código, nenhum PR.
> Aberta 04/11/2026 · worktree `repos/_worktrees/spec-cid10-apoio` · branch `spec/cid10-apoio` · base `origin/main` @ `b61351723`.

## O que é

Pedido literal do Gabriel (04/11/2026): *"O intuito é sempre usar o CID-11, porém ter a CID-10 para ajudar em filtros, comparações etc."*
O CID-11 segue sendo a ÚNICA classificação gravada no paciente. O CID-10 entra no schema `terminology` como **tabela de referência
derivada por mapeamento oficial da OMS**, para a busca, o filtro e a comparação, e **nunca é gravado no paciente**.

## Por que (a dor, com número)

1. **Hoje o CID-10 mora em lugar errado.** 686 linhas de `icd_synonyms` (343 `who-icd10to11map:code` + 343 `ops-cie10-es:title`,
   migration 560, PR #806, em prd) fingem ser "sinônimo curado pela clínica". Cobrem só F00-F99 (1 dos 22 capítulos do CID-10:
   343 de 11.243 categorias com código, 3%). [MEDIDO: `fatos-medidos.md` F1, F3]
2. **Somem no próximo promote de release.** `icd_synonyms` tem FK `(icd_uri, release)` e a 560 só inseriu para o release corrente;
   promover o release seguinte do CID-11 deixa as 686 linhas presas ao release antigo, sem aviso. [MEDIDO no DDL da 323 e da 560]
3. **Mapeamento muitos-para-muitos não cabe em sinônimo.** 1.172 dos 11.243 códigos CID-10 têm mais de um destino CID-11 (máximo 34);
   F84.0 e F84.1 caem juntos em 6A02.Z, F84.3 e F84.4 em 6A0Z. Um sinônimo perde essa informação. [MEDIDO: F4, F6]
4. **Não existe hoje "bloco CID-10" para filtrar.** `grep` de `icd10|cie10` em `src/` do backend e do frontend devolve 0 usos
   (só a migration 560 e o rótulo do `IcdSearchCombobox.tsx`). [MEDIDO]

Dor que some depois: a busca por qualquer código ou título CID-10 (não só F) acha a entidade CID-11; o mapeamento sobrevive a promote
de release; `icd_synonyms` volta a ser só termo curado; e o dado CID-10 tem UM dono.

## Não-objetivos

- **Não grava CID-10 no paciente** (D1; D514, D516). Nem coluna, nem cópia em `patient_therapeutic_projects.diagnoses`.
- **Não envia CID-10 a obra social.** Esta change NÃO revoga a D259 para envio; ela a AMPLIA só para uso interno (ver ⚑1).
- **Não é crosswalk automático de dado clínico**: nenhum paciente existente é reclassificado.
- **Não troca a classificação do paciente** nem o backfill de `patients.diagnosis`.
- **Não cria tela** sem o Gabriel nomear qual (⚑3). A 1ª entrega é dado + busca.
- **Não traduz** (cláusula 1.2.3): títulos ES só os da OPS; o que a OPS não tem fica com título EN da OMS, rotulado.
- Banco separado: decidido que NÃO. Mesmo schema `terminology`.

## Prior-art / pesquisa de mercado

- **[DOC] OMS** publica as duas tabelas de mapeamento (`mapping.zip`, 2025-01): 10→11 (um destino e vários destinos) e 11→10 (um destino).
  O readme diz que "conceitos do CID-10 podem não ter código único no CID-11". Medido: F4-F7.
- **[DOC] OMS ICD-11 Coding Tool / browser** mostram o equivalente CID-10 da entidade CID-11 a partir dessas mesmas tabelas (comportamento
  de produto do fornecedor, [VENDOR] quanto ao desenho de tela; não usado como norte).
- **[DOC] Nossa própria D259/D260/migration 560**: a ponte de vocabulário já existe e foi aceita pelo Gabriel em 03/11 (D260, sem `lex`).
- **[NÃO SEI]** como outros produtos brasileiros/argentinos guardam o par CID-10/CID-11. Não pesquisado nesta spec; se o Gabriel quiser,
  entra na Fase 0 como fato F-pesquisa.

## Impact

- **Ambiente de produção:** SIM, na Fase 1+ (migration em `terminology`, deploy automático no merge). Esta spec NÃO toca prd.
  Schema `terminology` é dado público de referência, não PHI (migration 323); nenhum dado de paciente entra.
- **Custo de API:** zero. Todas as fontes são arquivos públicos baixados uma vez; nenhuma chamada em runtime.
- **Licença/jurídico:** cláusula 1.2.3 (⚑2). **Decisão do produto:** D259 (⚑1).
