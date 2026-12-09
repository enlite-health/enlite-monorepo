#!/usr/bin/env bash
# Teste de `scripts/novo-repo-servico.sh` (S34.infra.1): `gh` e `terraform` FALSOS no PATH (registram argv e stdin em
# arquivo); nunca chama o gh real nem cria repo. Override para sabotagem local: NOVO_REPO_SCRIPT=/caminho/do/script.sh.
set -u
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="${NOVO_REPO_SCRIPT:-$AQUI/novo-repo-servico.sh}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/bin"
export GH_LOG="$TMP/gh.argv" GH_STDIN="$TMP/gh.stdin" TF_LOG="$TMP/tf.argv"
# Valores sintéticos: se qualquer um aparecer em stdout/stderr/argv, o teste falha.
SEG_PROV="SEGREDO-PROV-7f3a"; SEG_SA="SEGREDO-SA-91bc"; SEG_PRD="SEGREDO-PRD-44de"; SEG_STG="SEGREDO-STG-02aa"
export SEG_PROV SEG_SA SEG_PRD SEG_STG

cat > "$TMP/bin/gh" <<'SH'
#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
cat >> "$GH_STDIN"
SH
cat > "$TMP/bin/terraform" <<'SH'
#!/usr/bin/env bash
echo "$*" >> "$TF_LOG"
[ -n "${TF_SEM_OUTPUT:-}" ] && exit 1
case "$*" in
  *"stg output -raw project_id"*) printf '%s' "$SEG_STG" ;;
  *github_wif_provider*) printf '%s' "$SEG_PROV" ;;
  *github_deploy_sa_email*) printf '%s' "$SEG_SA" ;;
  *"prd output -raw project_id"*) printf '%s' "$SEG_PRD" ;;
  *) exit 1 ;;
esac
SH
chmod +x "$TMP/bin/gh" "$TMP/bin/terraform"
export PATH="$TMP/bin:$PATH"

FALHAS=0
ok() { echo "[ok] $1"; }
falha() { echo "[FALHOU] $1"; FALHAS=$((FALHAS + 1)); }
limpa() { : > "$GH_LOG"; : > "$GH_STDIN"; : > "$TF_LOG"; }
roda() { bash "$SCRIPT" "$@" >"$TMP/out" 2>"$TMP/err" </dev/null; }

# (a) dry-run (explícito e padrão): rc 0, 6 linhas de comando, nenhuma chamada a gh/terraform
for args in "meu-service --dry-run" "meu-service"; do
  limpa; roda $args; rc=$?
  n=$(grep -c '^\[dry-run\] ' "$TMP/out")
  { [ "$rc" = 0 ] && [ "$n" = 6 ] && [ ! -s "$GH_LOG" ] && [ ! -s "$TF_LOG" ]; } &&
    ok "(a) dry-run [$args]: rc 0, $n comandos, 0 chamadas a gh/terraform" ||
    falha "(a) dry-run [$args]: rc=$rc comandos=$n gh=$(wc -l < "$GH_LOG") tf=$(wc -l < "$TF_LOG")"
done

# (b) --aplicar: gh na ordem exata
limpa; roda meu-service --aplicar; rc=$?
cat > "$TMP/esperado" <<'EOF'
repo create enlite-health/meu-service --private --add-readme
api -X PUT repos/enlite-health/meu-service/branches/main/protection --input -
secret set GCP_WIF_PROVIDER --repo enlite-health/meu-service
secret set GCP_WIF_SA_EMAIL --repo enlite-health/meu-service
secret set GCP_PROJECT_ID --repo enlite-health/meu-service
secret set GCP_PROJECT_ID_STG --repo enlite-health/meu-service
EOF
{ [ "$rc" = 0 ] && diff -u "$TMP/esperado" "$GH_LOG" >"$TMP/diff"; } &&
  ok "(b) --aplicar: rc 0, 6 chamadas gh na ordem certa" || { falha "(b) --aplicar: rc=$rc"; cat "$TMP/diff" 2>/dev/null; }
grep -q '"contexts":\["quality / quality-gate"\]' "$GH_STDIN" && grep -q '"enforce_admins":true' "$GH_STDIN" &&
  ok "(b2) proteção envia quality / quality-gate + enforce_admins por stdin" || falha "(b2) corpo da proteção"

# (c) segredo: chega por stdin, nunca em argv/stdout/stderr
for v in "$SEG_PROV" "$SEG_SA" "$SEG_PRD" "$SEG_STG"; do
  grep -q "$v" "$GH_STDIN" || falha "(c) $v não chegou no stdin do gh"
  if grep -q "$v" "$GH_LOG" "$TMP/out" "$TMP/err"; then falha "(c) $v vazou em argv/stdout/stderr"; fi
done
[ "$FALHAS" = 0 ] && ok "(c) 4 segredos só no stdin do gh; 0 vazamento em argv/stdout/stderr (modo --aplicar)"
limpa; roda meu-service --dry-run
grep -q "SEGREDO-" "$TMP/out" "$TMP/err" && falha "(c) dry-run vazou segredo" || ok "(c) dry-run sem segredo"

# (d) nome inválido → rc != 0, nenhuma chamada
for n in "Meu-service" "meu" "1-service" "meu_service" "meu-service-x" "-service" ""; do
  limpa; roda "$n" --aplicar; rc=$?
  { [ "$rc" != 0 ] && [ ! -s "$GH_LOG" ]; } && ok "(d) nome '$n' rejeitado (rc $rc)" || falha "(d) nome '$n': rc=$rc"
done

# (e) output do terraform ausente → aborta ANTES de criar repo
limpa; TF_SEM_OUTPUT=1 roda meu-service --aplicar; rc=$?
{ [ "$rc" != 0 ] && [ ! -s "$GH_LOG" ] && grep -q "ausente no terraform" "$TMP/err"; } &&
  ok "(e) output ausente: rc $rc, 0 chamadas gh, mensagem clara" || falha "(e) output ausente: rc=$rc gh=$(wc -l < "$GH_LOG")"

echo "falhas: $FALHAS"
[ "$FALHAS" = 0 ]
