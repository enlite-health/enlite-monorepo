# Design — cid10-apoio

Contrato de dado e de comportamento. Nenhum SQL aqui é migration: é o texto que a task de contrato (T101) transforma em DDL.

## 1. Decisões fechadas (não reabrir)

| # | decisão | por quê |
|---|---|---|
| DF-1 | CID-11 é a ÚNICA classificação gravada no paciente. CID-10 é derivado pelo mapeamento e nunca gravado em `public` | D514 (um dono), D516 (derivado nunca gravado) |
| DF-2 | CID-10 mora no MESMO schema `terminology`. Banco separado não | decisão do Gabriel, 04/11 |
| DF-3 | A chave do mapeamento é o **código CID-11** (texto), sem FK para `icd_entities`; é resolvida contra `icd_releases.is_current` na consulta | F8: as tabelas OMS são 2025-01, o catálogo é 2026-01, e o promote não pode matar o dado |
| DF-4 | As DUAS tabelas OMS entram, como dois sentidos de fato distintos (`direction`): 10→11 serve à BUSCA; 11→10 serve à EXIBIÇÃO do "equivalente CID-10" de uma entidade CID-11 | F5/F6: os dois sentidos dão respostas diferentes (6A02.Z volta como bloco) |
| DF-5 | O tipo de correspondência é **derivado em view** da cardinalidade (F7: a OMS não entrega o tipo). Nunca coluna | D516 |
| DF-6 | Nomes pelo conceito, padrão `icd_*`: `icd10_categories`, `icd10_inclusion_terms`, `icd10_icd11_mappings` | D513 |
| DF-7 | Carga por migration GERADA e idempotente, no molde da 560 (deploy automático, sem passo manual, NOTICE com contagem esperada × inserida; zero é falha) | molde provado da 560/561 |
| DF-8 | `icd_synonyms` volta a ser só termo curado pela clínica. A retirada das 686 linhas é a Fase 4, DEPOIS da prova em prd, com régua de equivalência | D3 do pedido |
| DF-9 | Sem feature flag: só entra o que está pronto. A Fase 3 acrescenta o ramo CID-10 à busca JUNTO do ramo de sinônimos atual (aditivo); nada é removido antes da Fase 4 | CLAUDE.md do ebrain |
| DF-10 | Fases 0-3 = UM PR (D502). Fase 4 e Fase 5 são PRs próprios porque dependem de prova em prd e de resposta do Gabriel, o que um PR único não pode esperar | ⚑7 pede o OK |
| DF-11 | A UI (Fase 5) é condicional à resposta do ⚑3. Não invento tela | pedido |

## 2. Modelagem — as cinco perguntas de `modelar-dado`

| # | resposta | prova |
|---|---|---|
| 1. Dono | CID-10 categoria/bloco/capítulo: `terminology.icd10_categories` (nova, única). Mapa entre classificações: `terminology.icd10_icd11_mappings` (nova, única). Termo clínico curado: `terminology.icd_synonyms` (existente). Classificação do paciente: `patient_therapeutic_projects.diagnoses` (CID-11, inalterado) | `grep -rIil 'icd10\|cie10' worker-functions/src enlite-frontend/src` = 1 arquivo de rótulo e 0 de gravação (F14); o dono atual do CID-10 (`icd_synonyms` origem 560) é o que a Fase 4 retira |
| 2. Gravado ou derivado | O catálogo e o mapa são **fato de referência importado** (gravado, com origem e edição). O **equivalente exibido**, o **tipo de correspondência** e o **bloco CID-10 de uma entidade CID-11** são DERIVADOS: view/função de leitura, nunca coluna, nunca no paciente | views da §4; adaptador na Fase 3 |
| 3. Significado do NULL | `icd10_icd11_mappings.icd10_code IS NULL` = a OMS declarou "No Mapping" (36 linhas, F5) e **só isso**. `icd10_icd11_mappings.icd11_code_raw IS NULL` = sem pós-coordenação. `icd10_categories.title_es IS NULL` = a OPS não traz o código (F11: 293 códigos); mostra `title_en` com rótulo, nunca vazio ambíguo. `icd10_categories.parent_code IS NULL` = capítulo (raiz) | CHECK + COMMENT na T101 |
| 4. Vigência | Não há quantidade. O que tem época é a **edição da fonte**: `edition` (CID-10 OMS) e `source_release` (release CID-11 do mapa, hoje `2025-01`). Não é vigência de/até: o CID-10 está congelado; mapa novo da OMS = nova linha de `source_release` em carga explícita | colunas `edition`, `source_release` NOT NULL |
| 5. Sobreposição/duplicata | PK em `icd10_categories(code)`; UNIQUE em `icd10_icd11_mappings(direction, icd10_code, icd11_code)` (com `COALESCE` para o `No Mapping`); UNIQUE em `icd10_inclusion_terms(icd10_code, lower(term))`; CHECKs de domínio | T101/T102: teste que insere a duplicata e falha |

**Critérios de exclusão (todos conferidos):** coluna função de outras = nenhuma (tipo e equivalente são view) · mesma grandeza com 2 nomes sem
FK/derivação = o par CID-10 em `icd_synonyms` × `icd10_icd11_mappings`, e é por isso que a Fase 4 existe · quantidade sem período = nenhuma
quantidade · prefixo de fornecedor = nenhum (`who`/`ops` ficam em `created_by`/`source`, nunca no nome) · faixa de horário = não se aplica.

## 3. Contrato de tabelas (por extenso)

```
terminology.icd10_categories
  code        TEXT PK            -- "F70", "F70-F79" (bloco), "V" (capítulo, romano)
  kind        TEXT NOT NULL      -- CHECK IN ('chapter','block','category')
  chapter     TEXT NOT NULL      -- romano
  parent_code TEXT NULL          -- NULL = capítulo; FK auto-referente DEFERRABLE
  is_leaf     BOOLEAN NOT NULL
  title_en    TEXT NULL          -- origem OMS (tabela de mapeamento)
  title_es    TEXT NULL          -- origem OPS (Publicación Científica 554, vol. 1)
  edition     TEXT NOT NULL      -- ex. '2019' (a confirmar na T001)
  created_by  TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  CHECK (btrim(code) <> ''), CHECK (title_es IS NOT NULL OR title_en IS NOT NULL)

terminology.icd10_inclusion_terms      -- CONDICIONAL à T004 (Fase 0); se cair, a tabela NÃO nasce
  id UUID PK DEFAULT gen_random_uuid()
  icd10_code TEXT NOT NULL REFERENCES icd10_categories(code) ON DELETE CASCADE
  term TEXT NOT NULL, lang TEXT NOT NULL CHECK (lang IN ('es','en'))
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  UNIQUE (icd10_code, lower(term), lang)

terminology.icd10_icd11_mappings
  id UUID PK DEFAULT gen_random_uuid()
  direction   TEXT NOT NULL      -- CHECK IN ('icd10_to_icd11','icd11_to_icd10')
  icd10_code  TEXT NULL REFERENCES icd10_categories(code)   -- NULL só = "No Mapping"
  icd11_code  TEXT NOT NULL      -- tronco; SEM FK (DF-3); CHECK (btrim(icd11_code) <> '')
  icd11_code_raw TEXT NULL       -- texto OMS com pós-coordenação ("A&B"); NULL = sem
  is_primary  BOOLEAN NOT NULL   -- true no arquivo MapToOneCategory; sempre true em icd11_to_icd10
  source_release TEXT NOT NULL   -- release CID-11 do mapa ('2025-01')
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  UNIQUE (direction, COALESCE(icd10_code,''), icd11_code)
  CHECK (direction = 'icd10_to_icd11' OR is_primary)
```

`icd10_icd11_mappings` com `icd11_code` vazio no sentido 10→11 (81 categorias sem destino, F3): a linha NÃO é gravada; "sem destino" =
ausência de linha para uma categoria que existe em `icd10_categories` (a view `v_icd10_without_icd11` as lista). Um significado só.

## 4. Views (derivados, DF-5)

- `terminology.v_icd10_icd11_current`: junta `icd10_icd11_mappings` a `icd_entities` por `code` e `release = (release corrente)`; devolve
  `icd_uri`, `icd10_code`, `is_primary`, `direction`. É o ÚNICO ponto onde o código vira (uri, release).
- `terminology.v_icd_mapping_kind`: por `icd10_code` e por `icd11_code`, `fanout` (destinos) e `fanin` (origens) e o `kind` derivado:
  `one_to_one` · `many_to_one` (várias CID-10 → 1 CID-11, ex. F84.0/F84.1 → 6A02.Z) · `one_to_many` · `many_to_many` ·
  `to_block` (sentido 11→10 cuja origem é bloco/capítulo, ex. 6A02.Z → F80-F89) · `no_equivalent`.
- `terminology.v_icd_mapping_orphans`: linhas do mapa cujo `icd11_code` não existe no release corrente. Zero é o esperado depois do promote
  OU a lista do que o novo release perdeu. Premissa P5 mede o valor de hoje.

## 5. Como o "equivalente CID-10" é mostrado (regra decidida, vale para busca e para a UI condicional)

| kind (da entidade CID-11) | texto mostrado | nunca |
|---|---|---|
| `one_to_one` | `CID-10: F70` | |
| `many_to_one` | `CID-10 (aproximado): F84.0, F84.1` com a contagem | mostrar um só código como se fosse o equivalente |
| `to_block` | `CID-10 (bloco): F80-F89` | rotular o bloco como código |
| `one_to_many` (busca CID-10→CID-11) | todas as entidades destino, a `is_primary` primeiro, com "uma das N correspondências" | escolher uma sem dizer |
| `no_equivalent` | `Sem equivalente no CID-10` | deixar em branco |

Texto em es e pt-BR (i18n, nunca texto fixo). O rótulo "aproximado" é obrigatório sempre que `kind <> one_to_one`.

## 6. Busca (Fase 3)

Hoje: ramos de `icd_entities.title_es/title_en` e de `icd_synonyms.term`, todos sob `terminology.f_norm`
(`worker-functions/src/modules/terminology/infrastructure/IcdCatalogTerminology.ts:229-233`). A Fase 3 acrescenta: (a) ramo por **código
CID-10** exato/prefixo; (b) ramo por **título ES/EN** de `icd10_categories` e, se a T004 passar, por `icd10_inclusion_terms`; ambos resolvem as
entidades via `v_icd10_icd11_current` (direction `icd10_to_icd11`). O contrato `TerminologyPort` ganha UM método de leitura
`icd10EquivalentsOf(icd11Code)` (direction `icd11_to_icd10`) para a exibição; o `InMemoryTerminology` ganha o mesmo, e a suíte inteira segue
verde trocando o adaptador (regra D190/D259 §5).

## 7. Riscos nomeados

| risco | decisão que ele toca | tratamento |
|---|---|---|
| Amplia o escopo da D259 (que era "sem crosswalk", para envio) para uso interno | **D259** | ⚑1: OK do Gabriel, com ou sem Marcel. Sem o OK, a Fase 1 não abre |
| Licença 1.2.3: mapeamento e tradução "não são cobertos" | **D260** (`lex` fora) | ⚑2: decisão do Gabriel, registrada; os títulos ES são OPS e o mapa é público da OMS, mas o uso é decisão dele |
| Mapa 2025-01 contra catálogo 2026-01 | DF-3 | chave por código + view de órfãos + P5 |
| OPS e OMS divergem em 338 códigos (F11) | DF-6 | `title_es NULL` rotulado; carga mede e imprime a contagem |
| Mapeamento com perda (F6) | §5 | regra de exibição acima; nunca um código só como se fosse 1:1 |
| Promote de release perder o mapa | DF-3 | a Fase 3 imprime a contagem de órfãos no `--promote`; bloquear ou só avisar é ⚑5 (muda a semântica do promote) |
