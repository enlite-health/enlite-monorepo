#!/usr/bin/env bash
# Teste de `scripts/guard-sa-per-service.sh` (DEC PR-2B'; R-D3). Monta raizes sinteticas (terraform/environments/<env>/*.tf +
# architecture/sa-per-service-baseline.json) e prova os casos dos 2 lados: o que DEVE reprovar (rc 1), o que DEVE passar (rc 0),
# e os erros que nunca podem virar verde (rc 2). rc != 0 se qualquer caso falhar.
# Sabotagem local: GUARD_PY=/copia/adulterada.py bash scripts/guard-sa-per-service.test.sh  (os casos de reprovar viram FALHOU).
set -u
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUARD="$AQUI/guard-sa-per-service.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FALHAS=0; N=0

# fx <nome> [baseline_json] -> diretorio raiz vazio com baseline (default: sem legado)
fx() {
  local d="$TMP/$1"; mkdir -p "$d/architecture" "$d/terraform/environments"
  local vazio='{"versao":1,"compartilhadas":[]}'
  echo "${2:-$vazio}" > "$d/architecture/sa-per-service-baseline.json"; echo "$d"
}
tf() { mkdir -p "$1/terraform/environments/$2"; printf '%s\n' "$4" > "$1/terraform/environments/$2/$3"; }  # tf <dir> <env> <arq> <hcl>
mod() { printf 'module "%s" {\n  source                = "../../modules/cloud-run"\n  name                  = "%s"\n  service_account_email = %s\n  cpu_limit             = "1"\n}\n' "$1" "$2" "$3"; }
svc() { printf 'resource "%s" "%s" {\n  name = "%s"\n  template {\n    template {\n      %s\n      containers {\n        env {\n          name = "X"\n        }\n      }\n    }\n  }\n}\n' "$1" "$2" "$3" "$4"; }
caso() {  # caso <nome> <rc_esperado> <dir>
  N=$((N + 1)); local out got; out=$(bash "$GUARD" --root "$3" 2>&1); got=$?
  if [ "$got" = "$2" ]; then echo "[ok] $1: rc=$got"; else echo "[FALHOU] $1: esperado rc=$2, obtido rc=$got"; echo "$out" | sed 's/^/    /'; FALHAS=$((FALHAS + 1)); fi
}
LEGADO='{"versao":1,"compartilhadas":[{"env":"environments/stg","sa":"module.sa_x","servicos":["a","b"],"motivo":"legado de teste"}]}'

# ---- reprovar (rc 1) ----
d=$(fx dois-modulos); tf "$d" stg run.tf "$(mod ma a module.sa_x.email; mod mb b module.sa_x.email)"
caso "2 modulos cloud-run na MESMA SA" 1 "$d"
d=$(fx dois-resources); tf "$d" stg run.tf "$(svc google_cloud_run_v2_service s1 a 'service_account = module.sa_x.email'; svc google_cloud_run_v2_service s2 b 'service_account = module.sa_x.email')"
caso "2 google_cloud_run_v2_service na mesma SA" 1 "$d"
d=$(fx job-e-servico); tf "$d" prd run.tf "$(svc google_cloud_run_v2_service s1 a 'service_account = module.sa_x.email'; svc google_cloud_run_v2_job j1 b 'service_account = module.sa_x.email')"
caso "job + servico na mesma SA" 1 "$d"
d=$(fx modulo-e-resource); tf "$d" stg run.tf "$(mod ma a module.sa_x.email; svc google_cloud_run_v2_service s2 b 'service_account = module.sa_x.email')"
caso "modulo + resource na mesma SA" 1 "$d"
d=$(fx local-indireto); tf "$d" stg a.tf "$(mod ma a module.sa_x.email)"; tf "$d" stg b.tf $'locals {\n  sa = module.sa_x.email\n}\n'"$(mod mb b local.sa)"
caso "indirecao por local (outro arquivo) e resolvida" 1 "$d"
d=$(fx mesma-var); tf "$d" stg run.tf "$(mod ma a var.sa; mod mb b var.sa)"
caso "mesma var.sa em 2 servicos (igualdade textual)" 1 "$d"
d=$(fx default-compute); tf "$d" stg run.tf "$(svc google_cloud_run_v2_service s1 a '# sem service_account'; svc google_cloud_run_v2_service s2 b '')"
caso "2 resources SEM service_account (ambos SA default do Compute)" 1 "$d"
d=$(fx email-literal); tf "$d" stg run.tf "$(mod ma a '"x@p.iam.gserviceaccount.com"'; mod mb b '"x@p.iam.gserviceaccount.com"')"
caso "mesmo e-mail literal em 2 servicos" 1 "$d"
d=$(fx legado-mais-um "$LEGADO"); tf "$d" stg run.tf "$(mod ma a module.sa_x.email; mod mb b module.sa_x.email; mod mc c module.sa_x.email)"
caso "legado a+b no baseline, terceiro servico entra na SA" 1 "$d"
d=$(fx legado-outro-par "$LEGADO"); tf "$d" stg run.tf "$(mod ma a module.sa_x.email; mod mc c module.sa_x.email)"
caso "legado a+b no baseline, mas o par real e a+c" 1 "$d"
d=$(fx obsoleto "$LEGADO"); tf "$d" stg run.tf "$(mod ma a module.sa_x.email; mod mb b module.sa_y.email)"
caso "baseline obsoleto (legado ja foi separado)" 1 "$d"

# ---- passar (rc 0) ----
d=$(fx distintas); tf "$d" stg run.tf "$(mod ma a module.sa_x.email; mod mb b module.sa_y.email)"
caso "SAs distintas" 0 "$d"
d=$(fx legado-ok "$LEGADO"); tf "$d" stg run.tf "$(mod ma a module.sa_x.email; mod mb b module.sa_x.email)"
caso "grupo igual ao baseline (legado declarado)" 0 "$d"
d=$(fx outro-ambiente); tf "$d" stg run.tf "$(mod ma a module.sa_x.email)"; tf "$d" prd run.tf "$(mod ma a module.sa_x.email)"
caso "mesma SA em ambientes DIFERENTES nao e compartilhamento" 0 "$d"
d=$(fx comentado); tf "$d" stg run.tf "$(mod ma a module.sa_x.email)"$'\n/*\nmodule "mc" {\n  source = "../../modules/cloud-run"\n  service_account_email = module.sa_x.email\n}\n*/\n# module "md" {\n// }\n'
caso "bloco de comentario /* */ com modulo no col 0 nao conta" 0 "$d"
d=$(fx chave-em-comentario); tf "$d" stg run.tf $'module "ma" {\n  source = "../../modules/cloud-run"\n  name = "a"\n  # }\n  service_account_email = module.sa_x.email\n}\nmodule "mb" {\n  source = "../../modules/cloud-run"\n  name = "b"\n  service_account_email = module.sa_x.email\n}\n'
caso "chave '}' dentro de comentario nao fecha o bloco (SA compartilhada ainda e vista)" 1 "$d"
d=$(fx modulo-de-sa); tf "$d" stg run.tf "$(mod ma a module.sa_x.email)"$'\nmodule "sa_y" {\n  source = "../../modules/service-account"\n  service_account_email = module.sa_x.email\n}'
caso "modulo que nao e cloud-run e ignorado" 0 "$d"
d=$(fx pasta-modules); tf "$d" stg run.tf "$(mod ma a module.sa_x.email)"; mkdir -p "$d/terraform/modules/cloud-run"
printf 'resource "google_cloud_run_v2_service" "this" {\n  name = "x"\n  template {\n    service_account = var.service_account_email\n  }\n}\nresource "google_cloud_run_v2_service" "that" {\n  name = "y"\n  template {\n    service_account = var.service_account_email\n  }\n}\n' > "$d/terraform/modules/cloud-run/main.tf"
caso "terraform/modules/ (definicao do modulo) nao e lido" 0 "$d"
d=$(fx interpolacao); tf "$d" stg run.tf "$(mod ma a '"${data.google_project.this.number}-compute@developer.gserviceaccount.com"'; mod mb b module.sa_y.email)"
caso "string com \${...} e chaves nao quebra o parser" 0 "$d"
d=$(fx fn-var-distintas); tf "$d" stg run.tf "$(mod ma a var.sa_a; mod mb b var.sa_b)"
caso "FN MEDIDO: var.a e var.b valendo a mesma SA nao sao vistas (rc 0)" 0 "$d"

# ---- erro: nunca pode virar verde (rc 2) ----
d=$(fx sem-servico); tf "$d" stg run.tf 'locals {
  a = "b"
}'
caso "0 servicos lidos = nao medi (rc 2)" 2 "$d"
d=$(fx hcl-quebrado); tf "$d" stg run.tf $'module "ma" {\n  source = "../../modules/cloud-run"\n  service_account_email = module.sa_x.email\n'
caso "bloco HCL nao fecha (rc 2)" 2 "$d"
d=$(fx sem-motivo '{"versao":1,"compartilhadas":[{"env":"environments/stg","sa":"module.sa_x","servicos":["a","b"],"motivo":" "}]}'); tf "$d" stg run.tf "$(mod ma a module.sa_x.email; mod mb b module.sa_x.email)"
caso "entrada de baseline sem motivo (rc 2)" 2 "$d"
d=$(fx sem-baseline); rm "$d/architecture/sa-per-service-baseline.json"; tf "$d" stg run.tf "$(mod ma a module.sa_x.email)"
caso "baseline ausente (rc 2)" 2 "$d"

echo "$N casos, $FALHAS falha(s)"
[ "$FALHAS" -eq 0 ]
