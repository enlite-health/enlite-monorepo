#!/usr/bin/env bash
# Teste de `scripts/guard-domain-ownership.sh` (DEC PR-2B; R-D1, R-D2, R-D5). Monta raizes sinteticas (ownership.json,
# ownership-modules.json, baseline, worker-functions/src, repo git para --base) e prova os casos dos 2 lados:
# o que DEVE reprovar (exit 1) e o que DEVE passar (exit 0). rc != 0 se qualquer caso falhar.
# Sabotagem local: GUARD_PY=/copia/adulterada.py bash scripts/guard-domain-ownership.test.sh  (os casos de reprovar viram FALHOU).
set -u
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUARD="$AQUI/guard-domain-ownership.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FALHAS=0; N=0

# fx <nome> <extracted:true|false> <baseline_patients:int> [servedBy_do_patient]  -> imprime o diretorio
fx() {
  local d="$TMP/$1"; mkdir -p "$d/architecture" "$d/worker-functions/src/modules/case" "$d/worker-functions/src/modules/matching" "$d/worker-functions/migrations"
  cat > "$d/architecture/ownership.json" <<EOF
{"versao":1,"tables":{
 "public.patients":{"owner":"patient","extracted":$2},
 "public.patient_x":{"owner":"patient","extracted":false${BORN_X:-}},
 "public.patient_y":{"owner":"patient","extracted":false},
 "public.workers":{"owner":"provider","extracted":false},
 "public.pathology_types":{"owner":null,"extracted":false${BORN_NULL:-}}},
 "routes":[{"method":"GET","path":"/p","owner":"patient","servedBy":"${4:-monolith}"}]}
EOF
  echo '{"versao":1,"modules":{"modules/case":["patient"],"modules/matching":["scheduler"]}}' > "$d/architecture/ownership-modules.json"
  echo "{\"versao\":1,\"writers_outside_owner\":{\"public.patients\":$3}}" > "$d/architecture/ownership-baseline.json"
  echo "$d"
}
src() { printf '%s\n' "$3" > "$1/worker-functions/src/$2"; }   # src <dir> <rel> <conteudo>
# caso <nome> <rc_esperado> <dir> <args...>
caso() {
  local nome="$1" esp="$2" dir="$3"; shift 3; N=$((N + 1))
  local out got; out=$(bash "$GUARD" --root "$dir" "$@" 2>&1); got=$?
  if [ "$got" = "$esp" ]; then echo "[ok] $nome: rc=$got"; else echo "[FALHOU] $nome: esperado rc=$esp, obtido rc=$got"; echo "$out" | sed 's/^/    /'; FALHAS=$((FALHAS + 1)); fi
}

# ---- R-D2: escritor dentro x fora x baseline ----
d=$(fx dentro false 0);   src "$d" modules/case/a.ts 'const q = `INSERT INTO patients (a) VALUES ($1)`;'
caso "escritor DENTRO do dono, baseline 0" 0 "$d" --all
d=$(fx fora false 0);     src "$d" modules/matching/a.ts 'const q = `INSERT INTO patients (a) VALUES ($1)`;'
caso "escritor FORA do dono, baseline 0 (+1)" 1 "$d" --all
d=$(fx fora-bl1 false 1); src "$d" modules/matching/a.ts 'const q = `INSERT INTO patients (a) VALUES ($1)`;'
caso "escritor FORA, baseline 1 (igual nao reprova: > e nao >=)" 0 "$d" --all
d=$(fx fora-bl1b false 1); src "$d" modules/matching/a.ts 'const q = `UPDATE patients SET a = 1`;'; src "$d" modules/matching/b.ts 'const q = `DELETE FROM patients`;'
caso "2 escritores FORA, baseline 1 (+1)" 1 "$d" --all
d=$(fx dir-solto false 0); mkdir -p "$d/worker-functions/src/infrastructure"; src "$d" infrastructure/a.ts 'const q = `UPDATE patients SET a = 1`;'
caso "diretorio fora de modules/ nao e casa de ninguem" 1 "$d" --all

# ---- catalogo de formas de escrita (cada uma, FORA do dono com baseline 0, deve reprovar) ----
forma() { local nome="$1" cod="$2" d; d=$(fx "f$N" false 0); src "$d" modules/matching/a.ts "$cod"; caso "forma: $nome" 1 "$d" --all; }
forma 'INSERT multilinha'           $'const q = `INSERT INTO\n  patients (a) VALUES ($1)`;'
forma 'UPDATE'                      'const q = `UPDATE patients SET a = 1`;'
forma 'DELETE FROM'                 'const q = `DELETE FROM patients WHERE id = $1`;'
forma 'CTE WITH ... INSERT'         'const q = `WITH x AS (INSERT INTO patients (a) VALUES ($1) RETURNING id) SELECT * FROM x`;'
forma '${tabela} const resolvida'   $'const TBL = \'patients\';\nconst q = `UPDATE ${TBL} SET a = 1`;'
forma 'schema entre aspas'          'const q = `UPDATE "public"."patients" SET a = 1`;'
forma 'COPY'                        'const q = `COPY patients (a) FROM STDIN`;'
forma 'TRUNCATE TABLE'              'const q = `TRUNCATE TABLE patients`;'
forma 'MERGE INTO'                  'const q = `MERGE INTO patients p USING x ON p.id = x.id WHEN MATCHED THEN DELETE`;'
forma 'aspas simples, em uma linha' "const q = 'UPDATE patients SET a = 1';"
forma 'ON CONFLICT DO UPDATE'       'const q = `INSERT INTO patients (a) VALUES ($1) ON CONFLICT (a) DO UPDATE SET b = 1`;'

# ---- controles negativos (NAO escrita: tem de passar mesmo FORA do dono) ----
neg() { local nome="$1" cod="$2" d; d=$(fx "n$N" false 0); src "$d" modules/matching/a.ts "$cod"; caso "negativo: $nome" 0 "$d" --all; }
neg 'so SELECT'                     'const q = `SELECT * FROM patients JOIN workers w ON true`;'
neg 'verbo em comentario'           $'// INSERT INTO patients (a)\n/* UPDATE patients SET a = 1 */\nconst x = 1;'
neg 'texto de log sem SQL'          'const m = `no patients found`;'
d=$(fx teste-fora false 0); mkdir -p "$d/worker-functions/src/modules/matching/__tests__"; src "$d" modules/matching/__tests__/a.test.ts 'const q = `UPDATE patients SET a = 1`;'
caso "arquivo de teste e ignorado" 0 "$d" --all

# ---- R-D1: tabela extraida ----
d=$(fx ext-true true 0);  src "$d" modules/case/a.ts 'const q = `INSERT INTO patients (a) VALUES ($1)`;'
caso "R-D1 extracted=true + escrita (mesmo no dono)" 1 "$d" --all
d=$(fx ext-false false 0); src "$d" modules/case/a.ts 'const q = `INSERT INTO patients (a) VALUES ($1)`;'
caso "R-D1 mesma fixture com extracted=false" 0 "$d" --all

# ---- --owner X --writers ----
d=$(fx w-fora false 0); src "$d" modules/matching/a.ts 'const q = `UPDATE patients SET a = 1`;'
caso "--owner patient --writers com 1 fora -> rc 1" 1 "$d" --owner patient --writers
[ "$(bash "$GUARD" --root "$d" --owner patient --writers | tail -1)" = "writers_outside_owner=1" ] && echo "[ok] linha writers_outside_owner=1" || { echo "[FALHOU] linha writers_outside_owner=1"; FALHAS=$((FALHAS + 1)); }; N=$((N + 1))
d=$(fx w-dentro false 0); src "$d" modules/case/a.ts 'const q = `UPDATE patients SET a = 1`;'
caso "--owner patient --writers so dentro -> rc 0" 0 "$d" --owner patient --writers

# ---- R-D5 e migrations novas (repo git; --base = commit antes) ----
gi() { git -c user.email=t@t -c user.name=t -c commit.gpgsign=false "$@"; }
mig() { # mig <nome> <extracted> <servedBy> <sql> <rc>
  local d; d=$(fx "m-$1" "$2" 0 "$3"); ( cd "$d" && git init -q -b main && gi add -A && gi commit -qm base )
  printf '%s\n' "$4" > "$d/worker-functions/migrations/900_nova.sql"; ( cd "$d" && gi add -A && gi commit -qm mig )
  caso "migration: $1" "$5" "$d" --all --base HEAD~1
}
mig 'CREATE TABLE sem entrada -> R-D5'            false monolith 'CREATE TABLE patient_novo (id int);' 1
mig 'CREATE TABLE com dono null -> R-D5'          false monolith 'CREATE TABLE pathology_types (id int);' 1
mig 'CREATE TABLE com entrada owner=provider'     false monolith 'CREATE TABLE IF NOT EXISTS workers (id int);' 0
mig 'CREATE TABLE dono patient c/ servico vivo'   false patient-service 'CREATE TABLE patient_x (id int);' 1
mig 'CREATE TABLE dono patient, so monolito'      false monolith 'CREATE TABLE patient_x (id int);' 0
mig 'ALTER TABLE em tabela extraida -> R-D1'      true monolith 'ALTER TABLE patients ADD COLUMN z int;' 1
mig 'mesma migration, extracted=false'            false monolith 'ALTER TABLE patients ADD COLUMN z int;' 0
mig 'comentario SQL nao conta'                    true monolith '-- ALTER TABLE patients ADD COLUMN z int;
SELECT 1;' 0
# ---- R-D5: excecao por tabela (`bornInMonolith`) ----
born=',"bornInMonolith":"itinerary still written in the monolith; authorized by X on 2026-01-01"'
BORN_X="$born" mig 'R-D5 excecao na tabela passa'          false patient-service 'CREATE TABLE patient_x (id int);' 0
out=$(bash "$GUARD" --root "$TMP/m-R-D5 excecao na tabela passa" --all --base HEAD~1 2>&1); N=$((N + 1))
case "$out" in *'R-D5 excecao '*'public.patient_x'*'authorized by X'*) echo "[ok] excecao usada e impressa";; *) echo "[FALHOU] excecao usada e impressa"; FALHAS=$((FALHAS + 1));; esac
mig 'R-D5 mesma migration sem excecao'                     false patient-service 'CREATE TABLE patient_x (id int);' 1
BORN_X=',"bornInMonolith":"  "' mig 'R-D5 excecao vazia'    false patient-service 'CREATE TABLE patient_x (id int);' 1
BORN_X="$born" mig 'R-D5 excecao nao cobre outra tabela'   false patient-service 'CREATE TABLE patient_x (id int);
CREATE TABLE patient_y (id int);' 1
BORN_NULL="$born" mig 'R-D5 excecao com dono null'         false patient-service 'CREATE TABLE pathology_types (id int);' 1

d=$(fx base-ruim false 0); ( cd "$d" && git init -q -b main && gi add -A && gi commit -qm base )
caso "--base inexistente falha fechado (rc != 0)" 1 "$d" --all --base nao-existe

echo "$N casos, $FALHAS falha(s)"
[ "$FALHAS" -eq 0 ]
