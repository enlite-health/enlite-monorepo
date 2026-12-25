#!/usr/bin/env bash
# R-B1 (spec borda-e-seguranca-operacao, F3): a borda não pode nascer (nem regredir) sem TLS >= 1.2 e sem Cloud Armor.
# Varre todo .tf de <terraform/> e reprova:
#   - google_compute_target_https_proxy / target_ssl_proxy sem `ssl_policy`;
#   - google_compute_backend_service sem `security_policy`;
#   - google_compute_ssl_policy fora de profile MODERN|RESTRICTED ou com min_tls_version diferente de TLS_1_2|TLS_1_3;
#   - `timeout_sec` em google_compute_backend_service sem instance group (serverless NEG: fixo e não configurável, doc D-5).
# Uso: guard-borda.sh <terraform/>   ->  exit 0 ok · 1 violação · 2 entrada inválida (inclui "nenhum proxy": zero é falha)
# Limite: casa atributo de 1º nível (2 espaços, formato do `terraform fmt`); `terraform fmt -check` no CI garante o formato.
set -u
TF="${1:?uso: $0 <terraform/>}"
[ -d "$TF" ] || { echo "ERRO: $TF não é diretório"; exit 2; }
rc=0
falha() { echo "FALHA: $*"; rc=1; }

blocos() { # $1 = tipo do recurso; um bloco por linha (arquivo:cabeçalho, depois as linhas do bloco separadas por \001)
  find "$TF" -name '*.tf' -not -path '*/.terraform/*' -print0 | xargs -0 awk -v t="$1" '
    $0 ~ "^resource \"" t "\" " { inb = 1; buf = FILENAME ":" $0 }
    inb && !($0 ~ "^resource \"" t "\" ") { buf = buf "\001" $0 }
    inb && /^}/ { print buf; inb = 0 }
  '
}

tem_attr() { grep -qE "$2" <<<"$1"; }  # $1 = bloco; $2 = regex com \001 como separador de linha

np=0
for tipo in google_compute_target_https_proxy google_compute_target_ssl_proxy; do
  while IFS= read -r b; do
    [ -n "$b" ] || continue
    np=$((np + 1))
    tem_attr "$b" $'\001  ssl_policy *= *[^ ]' || falha "${b%%$'\001'*} sem ssl_policy (TLS >= 1.2 não garantido)"
  done < <(blocos "$tipo")
done
[ "$np" -gt 0 ] || { echo "ERRO: nenhum target_https_proxy/target_ssl_proxy em $TF (zero é falha, não sucesso)"; exit 2; }

nb=0
while IFS= read -r b; do
  [ -n "$b" ] || continue
  nb=$((nb + 1))
  tem_attr "$b" $'\001  security_policy *= *[^ ]' || falha "${b%%$'\001'*} sem security_policy (Cloud Armor)"
  tem_attr "$b" $'\001  timeout_sec *=' && ! tem_attr "$b" $'\001 +group *= *google_compute_instance_group\\.' &&
    falha "${b%%$'\001'*} define timeout_sec (não configurável em serverless NEG)"
done < <(blocos google_compute_backend_service)
[ "$nb" -gt 0 ] || { echo "ERRO: nenhum google_compute_backend_service em $TF (zero é falha)"; exit 2; }

ns=0
while IFS= read -r b; do
  [ -n "$b" ] || continue
  ns=$((ns + 1))
  tem_attr "$b" $'\001  profile *= *"(MODERN|RESTRICTED)"' || falha "${b%%$'\001'*} com profile fora de MODERN/RESTRICTED"
  tem_attr "$b" $'\001  min_tls_version *= *"TLS_1_(2|3)"' || falha "${b%%$'\001'*} com min_tls_version fora de TLS_1_2/TLS_1_3"
done < <(blocos google_compute_ssl_policy)
[ "$ns" -gt 0 ] || { echo "ERRO: nenhum google_compute_ssl_policy em $TF (zero é falha)"; exit 2; }

[ "$rc" -eq 0 ] && echo "OK: $np proxy(s) com ssl_policy, $nb backend(s) com security_policy, $ns política(s) TLS"
exit "$rc"
