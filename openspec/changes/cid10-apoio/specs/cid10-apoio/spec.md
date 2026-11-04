# Spec (delta) — CID-10 como apoio ao CID-11 (cid10-apoio)

## ADDED Requirements

### Requirement: O paciente grava só CID-11

O sistema SHALL gravar no paciente apenas código CID-11; nenhuma coluna, tabela ou JSON de `public` SHALL conter código CID-10.

#### Scenario: nenhum CID-10 em `public`
- **GIVEN** a migration aplicada
- **WHEN** se consulta `information_schema.columns` por colunas de `public` com `icd10` ou `cie10` no nome
- **THEN** o resultado é vazio

### Requirement: O CID-10 tem dono único no schema `terminology`

O catálogo CID-10 SHALL morar em `terminology.icd10_categories` e o mapa em `terminology.icd10_icd11_mappings`, com a chave do mapa por código CID-11.

#### Scenario: duplicata barrada no banco
- **GIVEN** uma linha `(direction, icd10_code, icd11_code)` já gravada
- **WHEN** a mesma linha é inserida de novo
- **THEN** o banco rejeita com `23505`

### Requirement: Promote de release não apaga o mapa

O mapa SHALL ser resolvido contra o release corrente na consulta; promover um release novo SHALL NOT remover linhas do mapa.

#### Scenario: promote com código órfão
- **GIVEN** um release novo sem um código CID-11 presente no mapa
- **WHEN** o release é promovido
- **THEN** a linha do mapa permanece e `v_icd_mapping_orphans` a lista

### Requirement: A busca acha a entidade CID-11 por código ou título CID-10

A busca SHALL devolver as entidades CID-11 mapeadas para um código ou título CID-10, a correspondência primária primeiro, e SHALL manter os termos que já achava.

#### Scenario: autismo infantil
- **GIVEN** o mapa carregado
- **WHEN** se busca `F84.0`
- **THEN** a entidade `6A02.Z` aparece, marcada como correspondência aproximada

### Requirement: Correspondência que não é 1:1 nunca aparece como código único

O equivalente CID-10 SHALL ser rotulado "aproximado" ou "bloco" sempre que o tipo derivado não for `one_to_one`.

#### Scenario: entidade que volta como bloco
- **GIVEN** `6A02.Z` cujo equivalente no sentido 11→10 é o bloco `F80-F89`
- **WHEN** o equivalente é lido
- **THEN** o texto é "CID-10 (bloco): F80-F89" e nunca um código isolado

### Requirement: `icd_synonyms` volta a ser só termo curado (condicional)

Depois da prova em prd, as 686 linhas de origem `who-icd10to11map:code` e `ops-cie10-es:title` SHALL ser retiradas, e todos os termos da régua de 04/11 SHALL continuar achando a entidade.

#### Scenario: régua de equivalência
- **GIVEN** a retirada aplicada
- **WHEN** cada termo do teste de 04/11 é buscado
- **THEN** todos continuam OK; se algum falhar, a retirada é revertida
