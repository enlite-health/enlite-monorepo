# Fatos medidos — cid10-apoio (fonte única; append-only; refutado vira `❌ REFUTADO`)

Medidos em 04/11/2026 na árvore viva (`origin/main` @ `b61351723`) e nos arquivos públicos baixados para
`<scratchpad>/map/` (mapping.zip, 6.801.437 bytes) e `<scratchpad>/ops/` (Volume1.pdf, 30.356.864 bytes, 1164 páginas).
Marcação: [MEDIDO] · [DOC] · [VENDOR] · [NÃO SEI]. Cada fase aponta para estes F, nunca copia.

| F | fato | tipo | método |
|---|---|---|---|
| F1 | 686 linhas CID-10 em `icd_synonyms`: 343 `who-icd10to11map:code` + 343 `ops-cie10-es:title`, só F00-F99 | [MEDIDO] (cabeçalho da migration) + pedido | `sed -n 1,25p worker-functions/migrations/560_*.sql` |
| F2 | `icd_entities` PK `(icd_uri, release)`; `icd_synonyms` FK composta `(icd_uri, release)` ON DELETE CASCADE; 1 só release `is_current` (índice único parcial) | [MEDIDO] | `migrations/323_*.sql` (icd_releases_no_maximo_um_corrente, icd_entities_pkey, icd_synonyms_entity_fk) |
| F3 | `10To11MapToOneCategory.txt`: 11.243 categorias CID-10 (todas distintas), 22 capítulos; 11.162 com código CID-11 e 81 sem; 316 com pós-coordenação (`&` ou `/`); 2.090 códigos de 3 caracteres e 9.153 de 4 | [MEDIDO] | `python3 -I` sobre o `.txt` (csv, tab, 10ClassKind='category') |
| F4 | `10To11MapToMultipleCategories.txt`: 13.861 linhas `category`, 11.243 códigos CID-10, **1.172 com mais de 1 destino**, máximo 34 | [MEDIDO] | idem |
| F5 | `11To10MapToOneCategory.txt`: 17.919 linhas, 17.256 códigos CID-11 distintos; o lado CID-10 é **15.066 código, 2.359 faixa de bloco (ex. `F80-F89`), 494 outro** (capítulo em romano `XXI`, `VI`…; 36 literais `No Mapping`) | [MEDIDO] | idem |
| F6 | Mapeamento com perda confirmado: F84.0 e F84.1 → `6A02.Z`; F84.3 e F84.4 → `6A0Z`; F70 → `6A00.0`; e no sentido 11→10, `6A02.Z` e `6A0Z` voltam como **bloco `F80-F89`**, não como código | [MEDIDO] | idem |
| F7 | As tabelas NÃO trazem coluna de tipo de correspondência (equivalente/mais amplo/mais estreito). Colunas de 10→11: `10ClassKind, 10DepthInKind, icd10Code, icd10Chapter, icd10Title, 11ClassKind, 11DepthInKind, ICD-11 FoundationURI, Linearization (releaseURI), icd11Code, icd11Chapter, icd11Title`. 11→10: `Linearization (release) URI, icd11Code, icd11Chapter, icd11Title, icd10Code, icd10Chapter, icd10Title`. O "tipo" tem de ser DERIVADO da cardinalidade | [MEDIDO] | `head -1` de cada `.txt` |
| F8 | **As tabelas são do release 2025-01** (todas as 17.919 URIs 11→10 têm `release/11/2025-01`); o catálogo da casa é 2026-01. Logo a chave por CÓDIGO CID-11 (D2) é obrigatória, e a cobertura dos códigos 2025-01 no catálogo 2026-01 é premissa a medir | [MEDIDO] (URI) / cobertura [NÃO SEI] | `re.search('release/11/([^/]+)/')` |
| F9 | `icd10Title` das tabelas OMS vem em **inglês** para todas as categorias (serve de `title_en`) | [MEDIDO] | amostra A00.0, C50.9, I10, J45.9 |
| F10 | OPS Volume1.pdf → `pdftotext -layout` = 53.946 linhas; parse por regex `^[A-V,W-Z]\d\d(\.\d)?` dá 10.995 códigos distintos (2.039 de 3 + 8.956 de 4), com todas as letras A-Z menos U | [MEDIDO] | `pdftotext -layout Volume1.pdf v1.txt` + regex |
| F11 | **Divergência OPS × OMS**: interseção 10.950; só na OMS 293 (ex. A09.0, A97.x, B98.x, C79.9); só na OPS 45 (ex. A90, A91, B59, I84.x). As edições não são a mesma | [MEDIDO] | diff de conjuntos de código |
| F12 | Qualidade do parse fora do F: 8 de 8 códigos de amostra (A00.0, C50.9, I10, J45.9, Q90.0, Z00.0, F84.0, M54.5) com título ES correto; 9 títulos "suspeitos" por regex são todos legítimos (`Y90.x`, nível de álcool em mg/100 ml). **Amostra de 8, não verificação total**: acerto dos 10.995 é [NÃO SEI] | [MEDIDO] parcial | comparação visual da amostra |
| F13 | Termos de inclusão existem no PDF como linhas `Incluye:` e `Excluye:` (2.619 linhas), em texto corrido com quebra de linha, **sem estrutura por código**. Extrair "termo de inclusão por categoria" exige parse novo e não está provado | [MEDIDO] presença / extração [NÃO SEI] | `grep -cE '^\s*(Incluye|Excluye)'` |
| F14 | Hoje há 0 usos de `icd10`/`cie10` em `worker-functions/src` e `enlite-frontend/src` fora da migration 560 e do rótulo do `IcdSearchCombobox.tsx` | [MEDIDO] | `grep -rIil` |
| F15 | O diário registra o teste de 03-04/11 como **8/8 termos OK** (`docs/diario/2026-11/2026-11-03.md:177`); o pedido fala em 9. A lista exata não está no repo | [MEDIDO] | `grep` no diário do ebrain |
| F16 | Decisões herdadas: D259 (`docs/decisoes.md:7710`) "sem crosswalk CID-11→CIE-10/DSM" no contexto de envio à obra social, e diz que a cláusula 1.2.3 caiu "para esse caso"; D260 (`:7754`) tira o `lex` da frente | [MEDIDO] | leitura |

**Premissas NÃO medidas (a Fase 0 mede):** unicidade de `code` por release em `icd_entities`; cobertura dos códigos CID-11 do mapa 2025-01
no catálogo 2026-01 corrente; fonte DEIS Argentina (não localizada nem baixada); acerto total do parse OPS; como extrair inclusões.
