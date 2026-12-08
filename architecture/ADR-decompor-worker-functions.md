# ADR — Decompor o `worker-functions`: desvios aceitos e decisões de método

- **Status:** proposta pelo Dev — aguardando aprovação do Gabriel
- **Change:** `decompor-worker-functions` (ebrain `specs/decompor-worker-functions/`), card DEC PR-2A (T201)
- **Regra que obriga este arquivo (D862 / R-4):** desvio do desenho canônico só com ADR no mesmo PR.
- **Fontes de decisão:** D866 (veredito dos ADR-5..11), D867 (região), D869 (desvios do diagrama), D870 (sem `integration-service`),
  D902 (o Drawio saiu de cena: **nenhum `.drawio` é tocado; os desvios vivem só aqui**). Texto das decisões em ebrain `docs/decisoes.md`.
- **O que este PR entrega junto:** `architecture/ownership.json` (tabela → dono, rota → dono), gerado por
  `architecture/ownership/gerar-ownership.py` e travado por `architecture/ownership/test_ownership.py`.

## Matriz desvio × seção × fonte

| # | desvio | seção | fonte |
|---|---|---|---|
| 1 | App mobile em KMP, não React Native | `## Desvio D869-1` | D569 |
| 2 | Sem Redis/Memorystore | `## Desvio D869-2` | D414 |
| 3 | CDN do Firebase Hosting, não Cloud CDN | `## Desvio D869-3` | D403 (corte de 60 s) |
| 4 | `ops-service` = `attendance-service` | `## Desvio D869-4` | D567 |
| 5 | 13 serviços do Bloco6, não 9 | `## Desvio D869-5` | D866 ADR-7 |
| 6 | Cloud Run em west1, FHIR em east1 | `## Desvio D869-6` | D867 |
| 7 | Diagrama 8 (webhook do ClickUp) superado | `## Desvio D869-7` | D314 |
| 8 | PostgreSQL fica no 15 | `## Desvio D869-8` | D869 |
| 9 | Sem `integration-service` | `## Desvio D870-9` | D870 |
| 10 | Cloud Run, não GKE/Istio | `## Desvio D866-10` | D866 ADR-9 |

Decisões de método (não são desvio do diagrama, por isso têm outro prefixo e não entram na contagem de 10):
`## Decisão ADR-8`, `## Decisão ADR-10`, `## Divergência DF-16` (scheduler dono de vaga; serviços fora do doc).

## Desvio D869-1 — App mobile em Kotlin Multiplatform, não React Native

- **Diagrama:** app em React Native.
- **Decidido:** um app só, casca com módulos por setor, em KMP (Compose/SwiftUI), cada módulo em arquitetura hexagonal. V1 = módulo Care/prestador.
- **Por quê:** fronteiras entre setores controladas por ports & adapters desde o primeiro commit (D569, Diego propôs, Gabriel aprovou, 27/10/2026).
- **Efeito:** nenhum no `worker-functions`; o contrato HTTP do app é o mesmo.

## Desvio D869-2 — Sem Redis/Memorystore

- **Diagrama:** Redis/Memorystore como cache.
- **Decidido:** cache em memória por instância do Cloud Run, invalidado por versão lida do banco (TTL 30 s no `PermissionService`).
- **Por quê:** D414: não há evento confiável entre instâncias, e a versão no banco resolve a invalidação sem componente novo.
- **Risco aceito:** janela de até 30 s de decisão de autorização defasada entre instâncias.

## Desvio D869-3 — CDN do Firebase Hosting, não Cloud CDN

- **Diagrama:** Cloud CDN.
- **Decidido:** a borda estática segue no Firebase Hosting. O corte de 60 s do Hosting (D403) acaba com o LB HTTPS externo fixo + Cloud Armor da change `borda-e-seguranca-operacao`, que substitui a Fase 10 condicional do decompor (DF-25).
- **Efeito:** esta change não cria CDN.

## Desvio D869-4 — `ops-service` é o `attendance-service`

- **Diagrama/Bloco6:** `ops-service`.
- **Existe hoje:** `attendance-service` (check-in/presença, D567, schema `attendance`), hexagonal NestJS. É o precedente técnico do molde (ADR-11 da D866).
- **Decidido:** um serviço só, com o nome do código. Não se cria `ops-service` paralelo.

## Desvio D869-5 — 13 serviços do Bloco6, não 9

- **Diagrama:** 9 serviços.
- **Decidido:** os 13 do Bloco6 (D866 ADR-7). Padrão de nome `<dominio>-service`; o resíduo do monólito vira `provider-service` (o `worker-service` da D109 perde para o vocabulário do Bloco6).
- **Dono por tabela e por rota:** `architecture/ownership.json` (domínios: patient, scheduler, payer, provider, notification, permission, auth, phi, audit, media, profile, consent; mais `FORA-DOS-13` com destino explícito).

## Desvio D869-6 — Cloud Run em `southamerica-west1`, FHIR em `southamerica-east1`

- **Diagrama:** não cita região (medido), então a região vive aqui e no Bloco6.
- **Decidido (D867, Gabriel 01/12):** Cloud Run do `phi-service` em west1, ao lado do Cloud SQL e do `worker-functions`. Dataset/FHIR store e key ring do CMEK ficam em east1 porque a Healthcare API não existe em west1 (D862).
- **Efeito:** o hop `worker-functions` → `phi-service` fica na região; a travessia de região passa a ser `phi-service` → FHIR. Teto de latência: +20% no p95 de ponta a ponta (errata D862).

## Desvio D869-7 — Diagrama 8 (webhook do ClickUp → paciente) superado

- **Diagrama:** 8, webhook do ClickUp alimentando a plataforma.
- **Decidido:** D314 acabou com o sync automático ClickUp → plataforma; ClickUp é fonte só de carga manual pontual. O arquivo do diagrama já saiu do repo em 11/09; só esta ADR registra.

## Desvio D869-8 — PostgreSQL fica no 15

- **Diagrama:** PostgreSQL 16.
- **Decidido:** a migração para o 16 não entrou. Consequência de método: PG15 não tem `GRANT … WITH INHERIT FALSE`, então a membership das roles de serviço nas roles do monólito é NOINHERIT (ver ADR-6 da D866 e ADR-10 abaixo).

## Desvio D870-9 — Sem `integration-service`

- **Diagrama (7C):** `integration-service` (com n8n).
- **Decidido (D870):** o n8n não existe mais. Cada integração fica no serviço dono do dado:
  - Ana Care: temporária, tabelas `anacare_*` no `payer-service`; sai quando o app do prestador assumir check-in/out e reporte diário (077, 092).
  - Talentum: temporária, `talentum_*` no `provider-service`; será substituída por serviço interno.
  - Tactiq: fica, `tactiq_*` no `patient-service` (aba Admissão).
- **As 32 tabelas `FORA-DOS-13`:** 18 vivas com dono de serviço (conversa 5, catálogos e contato 4, Tactiq 3, prompts de IA 2, Ana Care 1, Talentum 3); 11 `agentes.*` vão aos bancos da Sol (10) e da Luz (1) na Fase 11; 3 mortas (`import_jobs`, `service_type_aliases`, `source_field_map`) vão a DROP na Fase 12 (DROP em prd é ato do Gabriel). Gravado em `ownership.json` (`origem: D870`, `destino`).
- **Aberto:** qual banco recebe as 10 tabelas da Sol (P-9, `[NÃO SEI]`). Registrar o que cada integração temporária grava e o que a substitui continua pendente por integração.

## Desvio D866-10 — Cloud Run, não GKE/Istio

- **Diagrama (7C, 7E, README):** GKE + Istio (mTLS).
- **Decidido (ADR-9 da D866, segue D108 e a errata da D862):** Cloud Run. O que substitui o mTLS do Istio para "transmission security" (HIPAA 164.312(e)(1)):
  1. TLS do Cloud Run;
  2. ID token OIDC com `aud` = URL do serviço de destino;
  3. invoker por IAM (SA por serviço, nunca a `enlite-functions-sa` compartilhada);
  4. ingress interno.
- **Prova exigida no S2 de cada serviço:** `curl` sem token → 403. Esta ADR não cria componente novo.

## Decisão ADR-8 — Monólito → serviços por strangler, banco único, GRANT/OWNER por serviço

- **Método:** strangler (D108, D109). O próprio `worker-functions` é a façade: middleware `routeOwnership` (DF-4) lê `ownership.json` e, para rota com `servedBy ≠ monolith`, faz proxy com ID token OIDC; identidade do usuário em `X-Forwarded-Authorization`, revalidada pelo serviço (DF-5).
- **Condição "depois do ABAC":** satisfeita (ABAC em prd desde 08/10/2026).
- **Gates da D109 por serviço:** o S0 de cada serviço registra, com prova, dimensionamento, fila de PRs limpa no módulo e "que dor resolve".
- **Uso do `ownership.json`:** fonte única de dono. Cada `tables.<nome>` tem **um** `owner`; cada rota tem **um** `owner` por entry (`index` ou `jobs-only`). Tabela ou rota sem decisão fica com `owner: null` + `pendencia` e o teste trava a lista (não cresce em silêncio).

## Decisão ADR-10 — Tabelas existentes continuam em `public`

- **Decidido:** tabela **existente** fica em `public`, sem `SET SCHEMA`: 94 funções resolvem `public` pelo `search_path` (F26). Schemas já existentes (`terminology`, `attendance`, `iam`, `agentes`) ficam como estão. Tabela **nova** de serviço novo nasce no schema do serviço (reconcilia com a D259). Renomear para `negocio`/`compliance` é LISTA.
- **Isolamento:** GRANT por tabela + OWNER por role do serviço (modelo owner/runtime/system).

### Seção DBA — os 4 riscos do modelo, com a contagem medida em `origin/main` (522 arquivos `.sql` em `worker-functions/migrations/`)

| risco | o que acontece | contagem medida |
|---|---|---|
| `SECURITY DEFINER` e `current_user` | dentro da função, `current_user` é o **dono** da função, não quem chamou; a checagem `pg_has_role(…,'app_runtime'\|'app_system','MEMBER')` (migration 411) precisa que as roles `S_runtime`/`S_system` sejam membro NOINHERIT (PG15, D869-8). Sem isso, leitura de `patients` dá 42501 (spike (a) da D866). | 95 ocorrências de `SECURITY DEFINER` nas migrations |
| Views | herdam o privilégio do **dono da view**, não do chamador; mover o dono muda o que a view enxerga | 31 `CREATE [OR REPLACE] VIEW` em 18 migrations |
| `GRANT … ON ALL TABLES` reexecutado | migration futura que reexecute o GRANT devolve acesso que o REVOKE do serviço tirou | 6 `GRANT … ON ALL TABLES` em 6 arquivos (qualquer verbo `ON ALL TABLES`: 10 em 10). O card citava 13 em 12; **não reproduzi**, a contagem acima é a medida |
| `ALTER DEFAULT PRIVILEGES` | tabela criada depois herda grants padrão que podem desfazer o REVOKE do S5 | 41 ocorrências de `DEFAULT PRIVILEGES` em 27 arquivos (bate com o card) |

Contagem: regex multilinha sobre os `.sql` de `worker-functions/migrations/` (sem comentário filtrado: piso/teto não separados). A migration de role/RLS em prd é ato do Gabriel (trilha Completa).

## Divergência DF-16 — onde o código diverge do Bloco6

- **`scheduler-service` é dono** de vaga, candidatura, enquadre e entrevista (o Bloco6 diz read-only). Prova no `ownership.json`: 29 tabelas `scheduler` (27 do `classify.py` + `ai_prompts` e `ai_prompt_audit_log` da D870) e 99 rotas.
- **Tabelas em `public`:** ver ADR-10.
- **Serviços que existem e não estão no Bloco6** (DS-6): `triage-service` (Luz no Chatwoot; fora dos 13, camada de agentes), `mobile-bff` (BFF do app do prestador, análogo ao `backoffice-bff`), `assistants-service` (assistentes no app, schema `chat`; camada de agentes), `munin`/`sol` (frota, fora dos 13), `chatbot` (legado Python da Luz; LISTA descomissionar). `attendance-service` é o D869-4.
- **Dono da Luz:** rotas `luz` (1) e `agentes.luz_prueba_turnos` (→ banco da Luz) existem no `ownership.json` mas não são um dos 13.

## Fora deste PR

- `EnLite_Bloco6_Microservicos.md` atualizado (T201/S22.dev.2): o arquivo deixou este repo em #971 (D891) e mora em ebrain `docs/arquitetura/repos/infra/architecture/`. Atualização depende de decisão do Gabriel (ver PR).
- Diff proposto ao `CLAUDE.md` do infra (DS-5, S22.dev.5): não aplicado aqui.
- Nenhum `.drawio` tocado (D902).
