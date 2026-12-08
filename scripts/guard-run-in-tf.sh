#!/usr/bin/env bash
# R-B4 (spec borda-e-seguranca-operacao, F2): todo Cloud Run de prd que um workflow deploya, e toda fila/tópico do
# mapa de dono, TEM de existir no terraform de prd. Quem cria serviço/fila/tópico à mão e o esquece fora do HCL
# reabre o buraco que a F2 fechou (o `plan` de prd deixa de enxergar o recurso).
# Uso: guard-run-in-tf.sh <terraform/> <.github/workflows/>   ->  exit 0 ok · 1 violação · 2 entrada inválida
# Limite medido: só os workflows DESTE repo (3 de 11 serviços de prd: worker-functions, worker-functions-mcp,
# enlite-frontend). Os outros 8 deployam de repos próprios e entram no mapa por revisão, não por este guard.
set -u
TF="${1:?uso: $0 <terraform/> <workflows/>}"
WF="${2:?uso: $0 <terraform/> <workflows/>}"
PRD="$TF/environments/prd"
rc=0
falha() { echo "FALHA: $*"; rc=1; }

[ -f "$PRD/cloud_run.tf" ] || { echo "ERRO: $PRD/cloud_run.tf ausente"; exit 2; }

mapa=$(sed -n '/cloud_run_services = {/,/^  }/p' "$PRD/cloud_run.tf" | sed -nE 's/^    "([a-z0-9-]+)" = \{.*/\1/p')
[ -n "$mapa" ] || { echo "ERRO: mapa cloud_run_services vazio (zero é falha, não sucesso)"; exit 2; }

n=0
for f in "$WF"/*-prd.yml; do
  [ -f "$f" ] || continue
  svc=$(sed -nE 's/^  SERVICE_NAME: *([a-z0-9-]+).*/\1/p' "$f" | head -1)
  [ -n "$svc" ] || continue
  n=$((n + 1))
  grep -qx "$svc" <<<"$mapa" || falha "$(basename "$f") deploya '$svc', que não está em cloud_run_services ($PRD/cloud_run.tf)"
done
[ "$n" -gt 0 ] || { echo "ERRO: nenhum workflow *-prd.yml com SERVICE_NAME em $WF (zero é falha)"; exit 2; }

own="$PRD/messaging_ownership.tf"
[ -f "$own" ] || { echo "ERRO: $own ausente"; exit 2; }
for k in $(sed -nE 's/^ *"((queue|topic)\/[a-z0-9-]+)" *=.*/\1/p' "$own"); do
  nome="${k#*/}"
  case "$k" in
    queue/*) grep -qE "^ *\"$nome\" *= *\{" "$PRD/cloud_tasks.tf" 2>/dev/null || falha "fila '$nome' tem dono mas não está em cloud_tasks.tf" ;;
    topic/*) grep -qE "name *= *\"$nome\"" "$PRD"/*.tf || falha "tópico '$nome' tem dono mas não há google_pubsub_topic com esse nome" ;;
  esac
done
# sentido inverso: fila no HCL sem dono no mapa
for q in $(sed -n '/cloud_tasks_queues = {/,/^  }/p' "$PRD/cloud_tasks.tf" 2>/dev/null | sed -nE 's/^    "([a-z0-9-]+)" = \{.*/\1/p'); do
  grep -qE "^ *\"queue/$q\" *=" "$own" || falha "fila '$q' em cloud_tasks.tf sem dono em messaging_ownership.tf"
done

[ "$rc" -eq 0 ] && echo "OK: $n workflow(s) de prd, $(wc -l <<<"$mapa" | tr -d ' ') serviço(s) no mapa"
exit "$rc"
